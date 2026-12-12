import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import type { ChatCommands, TranscriptTurn } from '@gugu/session-chat-ui';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { showRendererContentMenu, showRendererMessageMenu } from '@/lib/contentContextMenu';
import { openSentFile } from '@renderer/lib/chat/sent-message-open';
import { rendererLogger } from '@/lib/log';
import { platform } from '@/platform';
import { notifyCopied } from '@/lib/copyFeedback';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AcpChatStore } from './acp-chat-store';
import { selectedMessageText, sessionMessageQuoteSource } from './session-message-quote';
import { linkedFileAttachment, restoreSessionQuote, setSessionQuote } from './session-quote-draft';
import { sessionForwardPieces } from './session-message-forward';
import { openForward } from '@/components/chat/forwardToChats';
import { bindMessageQuoteTouchMenu } from './message-quote-touch-menu';
import { openCommentLine } from '../annotations/selection-line';
import { selectLinkForMenu } from '@/lib/selectLinkForMenu';
import { isWebLink } from '@shared/link-menu';
import { openWebLink } from '@renderer/lib/open-web-link';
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

type TranscriptReader = { chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } } };

export function useSessionMessageQuotes(store: (Pick<AcpChatStore, 'sessionId' | 'setDraftText'> & TranscriptReader) | null | undefined, editor: MutableRefObject<PromptEditorRef | null>, actions: SessionMessageActions) {
  const { translate } = useSessionMessages();
  const latest = useRef({ store, translate, actions });
  latest.current = { store, translate, actions };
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
        toast({ title: translateCurrent('session.copyFailed'), tier: 'error' });
      });
    };
    // A right press selects the word under it (macOS) before the menu event: only what was selected before it counts.
    const { root, itemId } = target;
    const menuRoot = target.menuRoot ?? root;
    // Snapshot text and range before menu focus or row recycling can change them.
    const capture = () => {
      const selection = root.ownerDocument.getSelection();
      return { selection: selectedMessageText(root, selection), at: selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
    };
    let pressed: ReturnType<typeof capture> | null = null;
    const press = (event: PointerEvent) => { if (event.button === 2) pressed = capture(); };
    const editable = (message: ReturnType<Target['message']>, acts: SessionMessageActions) =>
      message.role === 'user' && !message.guguDelivery && acts.canEdit?.(itemId);
    const linkActions = (anchor: HTMLAnchorElement | null, usable: (act: () => void) => () => void) => {
      const link = anchor?.getAttribute('href');
      return anchor && link ? {
        onCopyLink: usable(() => copy(link)),
        onOpenLink: usable(() => anchor.click()),
        ...(isWebLink(link) ? { onOpenLinkSystem: usable(() => { openWebLink(link, 'system'); }) } : {}),
      } : {};
    };
    const messageFiles = (message: ReturnType<Target['message']>, sessionId: string, clicked: Element | null, selection: string | undefined) => {
      const sentBody = clicked?.closest<HTMLElement>('[data-sent-message-body]');
      const sent = message.sentMessages;
      const carried = sent?.find(row => row.id === sentBody?.dataset.sentMessageBody) ?? (sent?.length === 1 ? sent[0] : undefined);
      // The card already marks a gone attachment. Do not offer to open it.
      const unavailable = sentBody?.querySelector('[data-attachment-unavailable]');
      const file = carried?.content_type === 'attachment' ? parseAttachmentContent(carried.content, carried.session_file
        ? { ...carried, session_file: { ...carried.session_file, session_id: sessionId } } : carried) : null;
      const quotedFiles = selection !== undefined ? [] : file ? [file] : readFileLinkLines(message.text).files.map(linkedFileAttachment);
      return { carried, file, quotedFiles, unavailable };
    };
    const open = (event: MouseEvent) => {
      const { store: current, actions: acts, translate: translateCurrent } = latest.current;
      if (!current) return;
      const clicked = isDom(event.target, 'Element') ? event.target : null;
      const anchor = clicked?.closest<HTMLAnchorElement>('a[href]') ?? null;
      // A link right-clicked with nothing selected before the press is selected first (@@@link-menu).
      const before = !acts.phone && pressed?.selection === undefined && selectLinkForMenu(anchor) ? null : pressed;
      pressed = null;
      const { selection, at } = before ?? capture();
      if (selection === null || (selection === undefined && clicked?.closest('input,textarea,[contenteditable]'))) return;
      const message = target.message();
      const text = selection ?? message.text;
      const { carried, file, quotedFiles, unavailable } = messageFiles(message, current.sessionId, clicked, selection);
      if (!text.trim() && !quotedFiles.length) return;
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
      if (before && selection === undefined) root.ownerDocument.getSelection()?.removeAllRanges();
      const present = () => {
        const usable = (act: () => void) => () => { if (alive.current && latest.current.store === current) act(); };
        const commands = target.commands?.();
        const { activeTurnSnapshot, committedTurns } = current.chatState.transcript.state;
        const source = sessionMessageQuoteSource(message, current.sessionId);
        const sender = target.sender?.();
        const turns = activeTurnSnapshot ? [...committedTurns, activeTurnSnapshot] : committedTurns;
        const pieces = sessionForwardPieces({ itemId, message, text: message.text, sender: sender ?? null, carried, turns });
        showRendererMessageMenu({
          x: event.clientX, y: event.clientY, isRetracted: false, content: text.trim() ? text : quotedFiles.at(0)?.fileName ?? '', hasSelection: selection !== undefined,
          ...(acts.phone ? { lift: { bubble: menuRoot, touchY: event.clientY, mine: message.role === 'user' } } : {}),
          onCopy: usable(() => copy(text)),
          // Phone selections are copied only. Quotes need a durable source.
          ...(source && (selection === undefined || !acts.phone) ? { onQuoteToComposer: usable(() => {
            // The files linked after the words are the quote's files: the card shows them, so their lines go.
            const words = selection ?? (quotedFiles.length && !file ? readFileLinkLines(text).text : text).trim();
            setSessionQuote(current, { source, text: words, sender: sender ?? '', ...(quotedFiles.length ? { files: quotedFiles } : {}) });
            editor.current?.focus('end');
          }) } : {}),
          ...(selection !== undefined && at && !acts.phone ? { onCommentSelection: usable(() => openCommentLine({ kind: 'session', sessionId: current.sessionId }, at,
            root.closest<HTMLElement>('[data-chat-scroll]') ?? root, {
              kind: 'message', messageId: itemId, authorId: null, text: selection,
              ...(source?.kind === 'session' ? { source } : {}),
              authorName: target.sender?.() ?? latest.current.translate(message.role === 'user' ? 'globalSearch.you' : 'globalSearch.agent'),
            })) } : {}),
          ...linkActions(anchor, usable),
          ...(file && carried && !unavailable ? { onOpenFile: usable(() => openSentFile(file, carried, commands)) } : {}),
          ...(editable(message, acts) ? { onEditMessage: usable(() => acts.onEdit?.(itemId)) } : {}),
          ...(acts.onForkSession ? { onForkSession: usable(acts.onForkSession) } : {}),
          ...(pieces ? { onForward: usable(() => openForward(pieces)) } : {}),
        });
      };
      present();
    };
    menuRoot.addEventListener('pointerdown', press, true);
    menuRoot.addEventListener('contextmenu', open);
    const unbindTouch = bindMessageQuoteTouchMenu(menuRoot, root, ({ x, y }) => {
      open(new MouseEvent('contextmenu', { clientX: x, clientY: y }));
    });
    return () => { menuRoot.removeEventListener('pointerdown', press, true); menuRoot.removeEventListener('contextmenu', open); unbindTouch(); };
  }, [editor]);
  return { onMessageTextMount, restorePrompt };
}
