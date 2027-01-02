import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import type { ChatAttachment, ChatCommands, TranscriptTurn } from '@gugu/session-chat-ui';
import { pathAttachmentTarget } from '@gugu/session-chat-ui/markdown-attachment-mentions';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels';
import { resolveAttachmentMimeType } from '@gugu/core/shared/imageMime.mjs';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { showRendererContentMenu, showRendererMessageMenu } from '@/lib/contentContextMenu';
import { chatMenuFile, messageFileActions, originalBytes, useMessageFileHandlers, type MenuFile } from '@/components/chat/messageFileActions';
import { downloadAttachment } from '@/lib/attachmentBytes';
import { deliveredSource } from '@renderer/lib/chat/delivered-message-presentation';
import { rendererLogger } from '@/lib/log';
import { safeFailureLine } from '../gugu-reason';
import { platform } from '@/platform';
import { capturePhoneTextSelection } from '@/components/chat/phoneTextSelectionSource';
import { notifyCopied } from '@/lib/copyFeedback';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AcpChatStore } from './acp-chat-store';
import { sessionMessageQuoteSource } from './session-message-quote';
import { quoteAnchor } from '@/components/chat/quoteMarks';
import { mountSelectionMarks } from './session-selection-marks';
import { addSessionSelection, linkedFileAttachment, restoreSessionQuote, setSessionQuote } from './session-quote-draft';
import { sessionForwardPieces } from './session-message-forward';
import { openForward } from '@/components/chat/forwardToChats';
import { bindMessageQuoteTouchMenu } from './message-quote-touch-menu';
import { openCommentLine } from '../annotations/selection-line';
import { messageLinkActions, useLinkHome } from '@/components/chat/messageLink';
import { dropPressSelection, menuAbout, messageMenuTarget, pressedSelection, type PressedSelection } from '@/components/chat/messageMenuTarget';
import { sessionFilePlace } from '../stores/open-file-in-file-editor';
import { isDom } from '@shared/dom-realm';

type Target = Parameters<NonNullable<ChatCommands['onMessageTextMount']>>[0];
const log = rendererLogger('session/message-actions');

/** Android keeps its own selection handles. Undefined: not an Android selection; null: its range was let go. */
function androidSelectionRange(root: HTMLElement, selected: boolean): Range | null | undefined {
  if (!selected || Capacitor.getPlatform() !== 'android') return undefined;
  const live = root.ownerDocument.getSelection();
  return live?.rangeCount ? live.getRangeAt(0).cloneRange() : null;
}

/** What a task page adds to the chat's message menu: the desktop edits and forks; the phone lifts the bubble as the chat's phone menu does. */
type SessionMessageActions = {
  canEdit?: (itemId: string) => boolean;
  onEdit?: (itemId: string) => void;
  onForkSession?: () => void;
  phone?: boolean;
};

/**
 * A task's own attachment as a menu's file (@@@message-menu-file). One the words link (`fileLinkLines`) is a chat's file
 * and is read as one: `resolveAttachment` answers only the row's thumbnail for it — a small picture, and nothing for a
 * file that is not a picture. Any other has its bytes read where its thumbnail reads them (`resolveAttachment`); a path
 * attachment is read only as a picture: a file there has nothing to read, so no Download.
 * Its name may be a label ("Image 1"), so its type is its inline bytes', its path's, or, for one its strip draws as a
 * picture (no kind, or `image`), a picture's.
 */
function attachmentMenuFile(attachment: ChatAttachment | undefined, commands: ChatCommands | undefined): MenuFile | null {
  if (!attachment) return null;
  const resolve = commands?.resolveAttachment, path = pathAttachmentTarget(attachment.id);
  const readable = resolve && (attachment.kind !== 'file' || !path);
  const declared = /^data:([^;,]+)/.exec(attachment.dataUrl ?? '')?.[1] ?? (attachment.kind === 'file' ? undefined : 'image/*');
  const mimeType = resolveAttachmentMimeType(path ?? '', declared);
  const linked = deliveredSource(attachment.href) ?? deliveredSource(attachment.id);
  if (linked) return { fileName: attachment.name, mimeType,
    read: () => originalBytes(linked), download: () => downloadAttachment(linked, attachment.name) };
  return { fileName: attachment.name, mimeType, ...(readable ? { read: async () => {
    const url = attachment.dataUrl ?? await resolve(attachment);
    if (!url) throw new Error('The attachment cannot be read');
    return (await fetch(url)).blob();
  } } : {}) };
}

/**
 * A file's rows are a chat file's rows (`messageFileActions`): a file the task sent, or one of its own attachments. Quote and
 * forward carry the message's words and the files it sent, never its own upload: an upload has only its bytes' rows (a
 * picture's copy, a download), no row it could not do.
 */
function fileTargetRows(file: string, message: ReturnType<Target['message']>, sessionId: string, commands: ChatCommands | undefined,
  options: Omit<Parameters<typeof messageFileActions>[1], 'hasWords' | 'close'>) {
  const sent = (message.sentMessages ?? []).map(row => row.session_file ? { ...row, session_file: { ...row.session_file, session_id: sessionId } } : row);
  const carried = chatMenuFile(sent, file, false);
  const own = carried ? null : attachmentMenuFile(message.attachments?.find(one => one.id === file), commands);
  const rows = messageFileActions(carried ?? own, { hasWords: !!message.text.trim(), close: () => {}, ...options });
  return own ? { ...rows, onCopy: rows.copyAttachment, onQuoteToComposer: undefined, onForward: undefined } : rows;
}

type TranscriptReader = { chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } } };

export function useSessionMessageQuotes(store: (Pick<AcpChatStore, 'sessionId' | 'setDraftText'> & Partial<Pick<AcpChatStore, 'projectId'>> & TranscriptReader) | null | undefined, editor: MutableRefObject<PromptEditorRef | null>, actions: SessionMessageActions) {
  const { translate } = useSessionMessages();
  const fileHandlers = useMessageFileHandlers();
  useLinkHome();
  const latest = useRef({ store, translate, actions, fileHandlers });
  latest.current = { store, translate, actions, fileHandlers };
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const restorePrompt = useCallback(({ text }: { text: string }) => {
    const current = latest.current.store;
    if (!current) return;
    const body = restoreSessionQuote(current, text);
    current.setDraftText(body);
    editor.current?.setText(body);
    editor.current?.focus('end');
  }, [editor]);
  const onMessageTextMount = useCallback((target: Target) => {
    const copy = (text: string, adjusted?: string) => {
      const translateCurrent = latest.current.translate;
      void platform.writeClipboardText(adjusted?.trim() ? adjusted : text).then(() => notifyCopied(translateCurrent('transcript.copied'))).catch(error => {
        log.error({ error }, 'Message copy failed');
        toast({ title: translateCurrent('session.copyFailed'), description: safeFailureLine(String((error as Error)?.message ?? error)), tier: 'error' });
      });
    };
    const { root, itemId } = target;
    const menuRoot = target.menuRoot ?? root;
    // The selection as a right press began (@@@menu-target), before menu focus or row recycling can change it; a touch on
    // a link or a file too, before Android selects under the hold. Whole-message holds clear incidental selection before opening.
    let pressed: PressedSelection | null = null;
    const press = (event: PointerEvent) => {
      const named = event.pointerType === 'touch' && isDom(event.target, 'Element') && !!event.target.closest('a[href],[data-message-file]');
      pressed = event.button === 2 || named ? pressedSelection(root) : null;
    };
    const editable = (message: ReturnType<Target['message']>, acts: SessionMessageActions) =>
      message.role === 'user' && !message.guguDelivery && acts.canEdit?.(itemId);
    const messageFiles = (message: ReturnType<Target['message']>, sessionId: string, clicked: Element | null, selection: string | undefined) => {
      const sentBody = clicked?.closest<HTMLElement>('[data-sent-message-body]');
      const sent = message.sentMessages;
      const carried = sent?.find(row => row.id === sentBody?.dataset.sentMessageBody) ?? (sent?.length === 1 ? sent[0] : undefined);
      const file = carried?.content_type === 'attachment' ? parseAttachmentContent(carried.content, carried.session_file
        ? { ...carried, session_file: { ...carried.session_file, session_id: sessionId } } : carried) : null;
      const quotedFiles = selection !== undefined ? [] : file ? [file] : readFileLinkLines(message.text).files.map(linkedFileAttachment);
      return { carried, file, quotedFiles };
    };
    // `on`: what was pressed — the event's target, or what a hold held (the hold's menu event is made, not delivered).
    const open = (event: MouseEvent, on: EventTarget | null) => {
      const { store: current, actions: acts, translate: translateCurrent } = latest.current;
      if (!current) return;
      const clicked = isDom(on, 'Element') ? on : null;
      const menu = messageMenuTarget(on, pressed ?? pressedSelection(root));
      pressed = null;
      if (!menu || (menu.kind !== 'selection' && clicked?.closest('input,textarea,[contenteditable]'))) return;
      const selection = menu.kind === 'selection' ? menu.text : undefined, at = menu.kind === 'selection' ? menu.at : null;
      const anchor = at && !acts.phone ? quoteAnchor(root, itemId, at) : undefined;
      const message = target.message();
      const text = selection ?? message.text;
      const { carried, file, quotedFiles } = messageFiles(message, current.sessionId, clicked, selection);
      const { about: fileAbout, copyAttachment, ...fileRows } = menu.kind === 'file'
        ? fileTargetRows(menu.file, message, current.sessionId, target.commands?.(), { mobile: !!acts.phone, ...latest.current.fileHandlers }) : {};
      const about = menuAbout(menu, fileAbout, false);
      if (menu.kind !== 'file' && !text.trim() && !quotedFiles.length) return;
      const range = androidSelectionRange(root, selection !== undefined);
      // The range was let go after the press: the system keeps the event.
      if (range === null) return;
      event.preventDefault();
      event.stopPropagation();
      // Android's handles stay with the system: Copy reads the adjusted selection.
      if (range) {
        void showRendererContentMenu([{ id: 'copy', label: translateCurrent('transcript.copySelection') }], { x: event.clientX, y: event.clientY }, range).then(action => {
          if (alive.current && latest.current.store === current && action === 'copy') copy(text, root.ownerDocument.getSelection()?.toString());
        }).catch(error => log.error({ error }, 'Message copy menu failed'));
        return;
      }
      dropPressSelection(root, menu);
      const selectable = () => acts.phone && menu.kind === 'message' && message.text.trim()
        ? capturePhoneTextSelection(root, event.clientX, event.clientY) : null;
      const present = () => {
        const usable = (act: () => void) => () => { if (alive.current && latest.current.store === current) act(); };
        const { activeTurnSnapshot, committedTurns } = current.chatState.transcript.state;
        const source = sessionMessageQuoteSource(message, current.sessionId);
        const sender = target.sender?.();
        const turns = activeTurnSnapshot ? [...committedTurns, activeTurnSnapshot] : committedTurns;
        const pieces = sessionForwardPieces({ itemId, message, text: message.text, sender: sender ?? null, carried, turns });
        showRendererMessageMenu({
          x: event.clientX, y: event.clientY, isRetracted: false, content: text.trim() ? text : quotedFiles.at(0)?.fileName ?? '', about,
          ...(acts.phone ? { lift: { bubble: menuRoot, touchY: event.clientY, mine: message.role === 'user',
            selection: selectable() } } : {}),
          onCopy: about === 'image' || about === 'image-only' ? copyAttachment : usable(() => copy(text)),
          // Phone selections are copied only. Quotes need a durable source.
          ...(source && (selection === undefined || !acts.phone) ? { onQuoteToComposer: usable(() => {
            // The files linked after the words are the quote's files: the card shows them, so their lines go.
            const words = selection ?? (quotedFiles.length && !file ? readFileLinkLines(text).text : text).trim();
            const quote = { source, text: words, sender: sender ?? '' };
            if (anchor) {
              addSessionSelection(current, { ...quote, anchor });
              root.ownerDocument.getSelection()?.removeAllRanges();
            } else setSessionQuote(current, { ...quote, ...(quotedFiles.length ? { files: quotedFiles } : {}) });
            editor.current?.focus('end');
          }) } : {}),
          ...(selection !== undefined && at && !acts.phone ? { onCommentSelection: usable(() => openCommentLine({ kind: 'session', sessionId: current.sessionId }, at,
            root.closest<HTMLElement>('[data-chat-scroll]') ?? root, {
              kind: 'message', messageId: itemId, authorId: null, text: selection,
              ...(source?.kind === 'session' ? { source } : {}),
              authorName: target.sender?.() ?? latest.current.translate(message.role === 'user' ? 'globalSearch.you' : 'globalSearch.agent'),
            })) } : {}),
          ...messageLinkActions(menu.kind === 'link' ? menu.link : null, () => current.projectId ? sessionFilePlace(current.projectId, current.sessionId) : null, copy, usable),
          ...(editable(message, acts) ? { onEditMessage: usable(() => acts.onEdit?.(itemId)) } : {}),
          ...(acts.onForkSession ? { onForkSession: usable(acts.onForkSession) } : {}),
          ...(pieces ? { onForward: usable(() => openForward(pieces)) } : {}),
          ...fileRows,
        });
      };
      present();
    };
    // Keep Android from selecting a word before the whole-message hold fires.
    if (actions.phone && platform.textSelection) root.setAttribute('data-phone-message-hold', '');
    // The message's bubble, and the strip of its own files above it.
    const unmark = store && !actions.phone ? mountSelectionMarks(store, root, menuRoot, itemId) : undefined;
    const roots = target.files ? [menuRoot, target.files] : [menuRoot];
    const menuAt = (event: MouseEvent) => open(event, event.target);
    for (const element of roots) { element.addEventListener('pointerdown', press, true); element.addEventListener('contextmenu', menuAt); }
    const unbindTouch = bindMessageQuoteTouchMenu(menuRoot, root, ({ x, y }, held) => {
      open(new MouseEvent('contextmenu', { clientX: x, clientY: y }), held);
    }, target.files, actions.phone);
    return () => { for (const element of roots) { element.removeEventListener('pointerdown', press, true); element.removeEventListener('contextmenu', menuAt); } root.removeAttribute('data-phone-message-hold'); unbindTouch(); unmark?.(); };
  }, [editor, store, actions.phone]);
  return { onMessageTextMount, restorePrompt };
}
