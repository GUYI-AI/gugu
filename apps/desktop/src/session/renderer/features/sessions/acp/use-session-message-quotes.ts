import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import type { ChatCommands } from '@gugu/session-chat-ui';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels';
import { withoutFileImages } from '@gugu/session-core/acp/inline-file-images';
import { showRendererContentMenu, showRendererMessageMenu } from '@/lib/contentContextMenu';
import { openSentFile } from '@renderer/lib/chat/sent-message-open';
import { rendererLogger } from '@/lib/log';
import { platform } from '@/platform';
import { notifyCopied } from '@/lib/copyFeedback';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AcpChatStore } from './acp-chat-store';
import { selectedMessageText, sessionMessageQuoteSource } from './session-message-quote';
import { restoreSessionQuote, setSessionQuote, turnFileAttachment } from './session-quote-draft';
import { sessionForwardPieces } from './session-message-forward';
import { openForward } from '@/components/chat/forwardToChats';
import type { TranscriptTurn } from '@gugu/session-chat-ui';
import { bindMessageQuoteTouchMenu } from './message-quote-touch-menu';
import { openCommentLine } from '../annotations/selection-line';
import { selectLinkForMenu } from '@/lib/selectLinkForMenu';
import { isWebLink } from '@shared/link-menu';
import { openWebLink } from '@renderer/lib/open-web-link';

type Target = Parameters<NonNullable<ChatCommands['onMessageTextMount']>>[0];
const log = rendererLogger('session/message-actions');

/** What a task page adds to the chat's message menu: the desktop edits and forks; the phone lifts the bubble as the chat's phone menu does. */
export type SessionMessageActions = {
  canEdit?: (itemId: string) => boolean;
  onEdit?: (itemId: string) => void;
  onForkTask?: () => void;
  phone?: boolean;
};


/** The chat's own message menu on the timeline's bubbles, and restoration of previously saved prompts. */
/** The turns a forwarded answer finds its prompt in. */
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
    const copy = (text: string, adjusted?: () => string | undefined) => {
      const t = latest.current.translate;
      void platform.writeClipboardText(adjusted?.()?.trim() ? adjusted()! : text).then(() => notifyCopied(t('transcript.copied'))).catch(error => {
        log.error({ error }, 'Message copy failed');
        toast({ title: t('task.copyFailed'), tier: 'error' });
      });
    };
    // A right press selects the word under it (macOS) before the menu event: only what was selected before it counts.
    let pressed: { selection: string | null | undefined; at: Range | null } | null = null;
    const selectionAt = () => { const current = target.root.ownerDocument.getSelection(); return current?.rangeCount ? current.getRangeAt(0).cloneRange() : null; };
    const press = (event: PointerEvent) => {
      if (event.button === 2) pressed = { selection: selectedMessageText(target.root, target.root.ownerDocument.getSelection()), at: selectionAt() };
    };
    const open = (event: MouseEvent) => {
      const current = latest.current.store;
      if (!current) return;
      // A link right-clicked with nothing selected before the press is selected first (@@@link-menu).
      const linkSelected = !latest.current.actions.phone && pressed?.selection === undefined
        && selectLinkForMenu(event.target instanceof Element ? event.target.closest('a[href]') : null);
      const before = linkSelected ? null : pressed;
      pressed = null;
      const selection = before ? before.selection : selectedMessageText(target.root, target.root.ownerDocument.getSelection());
      const at = before ? before.at : selectionAt();
      if (selection === null) return;
      const clicked = event.target instanceof Element ? event.target : null;
      const { actions: acts } = latest.current;
      if (selection === undefined && clicked?.closest('input,textarea,[contenteditable]')) return;
      const message = target.message();
      const text = selection ?? message.text;
      const sent = message.sentMessages;
      const carried = sent?.find(row => row.id === clicked?.closest<HTMLElement>('[data-sent-message-body]')?.dataset.sentMessageBody) ?? (sent?.length === 1 ? sent[0] : undefined);
      // The card has already said this file is gone: the menu does not offer to open it.
      const unavailable = !!clicked?.closest('[data-sent-message-body]')?.querySelector('[data-attachment-unavailable]');
      const file = carried?.content_type === 'attachment' ? parseAttachmentContent(carried.content, carried.session_file
        ? { ...carried, session_file: { ...carried.session_file, session_id: current.sessionId } } : carried) : null;
      // The whole message quotes with its files: one the agent sent, or the ones a person attached to the prompt.
      const quotedFiles = selection !== undefined ? [] : file ? [file] : (message.files ?? []).map(turnFileAttachment);
      if (!text.trim() && !quotedFiles.length) return;
      // Whole-message copy keeps a snapshot; selected text can still be extended with handles.
      const selectionRange = selection !== undefined && Capacitor.getPlatform() === 'android'
        ? target.root.ownerDocument.getSelection()?.getRangeAt(0).cloneRange() : undefined;
      event.preventDefault();
      event.stopPropagation();
      // Android's selection handles stay with the system: the copy menu keeps the range they adjust.
      if (selectionRange) {
        void showRendererContentMenu([{ id: 'copy', label: latest.current.translate(selection === undefined ? 'transcript.copyMessage' : 'transcript.copySelection') }], { x: event.clientX, y: event.clientY }, selectionRange).then(action => {
          if (alive.current && latest.current.store === current && action === 'copy') copy(text, selectionRange ? () => target.root.ownerDocument.getSelection()?.toString() : undefined);
        }).catch(error => log.error({ error }, 'Message copy menu failed'));
        return;
      }
      if (before && selection === undefined) target.root.ownerDocument.getSelection()?.removeAllRanges();
      const usable = (act: () => void) => () => { if (alive.current && latest.current.store === current) act(); };
      const anchor = clicked?.closest<HTMLAnchorElement>('a[href]');
      const link = anchor?.getAttribute('href');
      const commands = target.commands?.();
      const transcript = current.chatState.transcript.state;
      const turns = transcript.activeTurnSnapshot ? [...transcript.committedTurns, transcript.activeTurnSnapshot] : transcript.committedTurns;
      // Snapshot before the menu takes focus or virtualization reuses the row.
      const source = sessionMessageQuoteSource(message, current.sessionId);
      // The name the row shows; a row that shows none quotes none rather than a guessed one.
      const quoteSender = target.sender?.() ?? '';
      const pieces = sessionForwardPieces({ itemId: target.itemId, message, text: message.text, sender: target.sender?.() ?? null, carried, turns });
      showRendererMessageMenu({
        x: event.clientX, y: event.clientY, isRetracted: false, content: text.trim() ? text : quotedFiles[0]?.fileName ?? '', hasSelection: selection !== undefined,
        ...(acts.phone ? { lift: { bubble: menuRoot, touchY: event.clientY, mine: message.role === 'user' } } : {}),
        onCopy: usable(() => copy(text)),
        // Quoted the way a chat quotes: a card above the composer, the source kept, the typed words untouched. The whole
        // message, or on a computer the selection, which is also commented on: 复制 · 引用 · 评论. A phone's selection is
        // copied only. A row with no durable source yet (still being written) cannot be quoted.
        ...(source && (selection === undefined || !acts.phone) ? { onQuoteToComposer: usable(() => {
          // A picture placed in the words is one of the files: the card shows it, so its place in the words goes.
          const words = selection ?? withoutFileImages(text, id => quotedFiles.some(quoted => quoted.source.kind === 'item' && quoted.source.itemId === id)).trim();
          setSessionQuote(current, { source, text: words, sender: quoteSender, ...(quotedFiles.length ? { files: quotedFiles } : {}) });
          editor.current?.focus('end');
        }) } : {}),
        ...(selection !== undefined && at && !acts.phone ? { onCommentSelection: usable(() => openCommentLine({ kind: 'session', sessionId: current.sessionId }, at,
          target.root.closest<HTMLElement>('[data-chat-scroll]') ?? target.root, {
            kind: 'message', messageId: target.itemId, authorId: null, text: selection,
            authorName: target.sender?.() ?? latest.current.translate(message.role === 'user' ? 'globalSearch.you' : 'globalSearch.agent'),
          })) } : {}),
        ...(link ? {
          onCopyLink: usable(() => copy(link)),
          // The link's own click: a reference, a group file, a working-folder file and a web link each open their own way.
          onOpenLink: usable(() => anchor?.click()),
          ...(isWebLink(link) ? { onOpenLinkSystem: usable(() => { openWebLink(link, 'system'); }) } : {}),
        } : {}),
        ...(file && carried && !unavailable ? { onOpenFile: usable(() => openSentFile(file, carried, commands)) } : {}),
        ...(message.role === 'user' && !message.guguDelivery && acts.canEdit?.(target.itemId) ? { onEditMessage: usable(() => acts.onEdit?.(target.itemId)) } : {}),
        ...(acts.onForkTask ? { onForkTask: usable(acts.onForkTask) } : {}),
        ...(pieces ? { onForward: usable(() => openForward(pieces)) } : {}),
      });
    };
    const menuRoot = target.menuRoot ?? target.root;
    menuRoot.addEventListener('pointerdown', press, true);
    menuRoot.addEventListener('contextmenu', open);
    const unbindTouch = bindMessageQuoteTouchMenu(menuRoot, target.root, ({ x, y }) => {
      open(new MouseEvent('contextmenu', { clientX: x, clientY: y }));
    });
    return () => { menuRoot.removeEventListener('pointerdown', press, true); menuRoot.removeEventListener('contextmenu', open); unbindTouch(); };
  }, [editor]);
  return { onMessageTextMount, restorePrompt };
}
