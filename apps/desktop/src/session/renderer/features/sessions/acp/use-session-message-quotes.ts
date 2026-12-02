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
type SessionMessageActions = {
  canEdit?: (itemId: string) => boolean;
  onEdit?: (itemId: string) => void;
  onForkSession?: () => void;
  phone?: boolean;
};


/** The chat's own message menu on the timeline's bubbles, and restoration of previously saved prompts. */
/** The turns a forwarded answer finds its prompt in. */
type TranscriptReader = { chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } } };

type SessionQuoteStore = Pick<AcpChatStore, 'sessionId' | 'setDraftText'> & TranscriptReader;
type QuoteMenuLatest = {
  store: SessionQuoteStore | null | undefined;
  translate: ReturnType<typeof useSessionMessages>['translate'];
  actions: SessionMessageActions;
};
type QuoteMenuScope = {
  latest: MutableRefObject<QuoteMenuLatest>;
  alive: MutableRefObject<boolean>;
  editor: MutableRefObject<PromptEditorRef | null>;
};
type MenuPress = { selection: string | null | undefined; at: Range | null };
type CopyMessage = (text: string, adjusted?: () => string | undefined) => void;

export function useSessionMessageQuotes(store: SessionQuoteStore | null | undefined, editor: MutableRefObject<PromptEditorRef | null>, actions: SessionMessageActions) {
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
  const onMessageTextMount = useCallback((target: Target) => bindSessionMessageMenu(target, { latest, alive, editor }), [editor]);
  return { onMessageTextMount, restorePrompt };
}

function bindSessionMessageMenu(target: Target, scope: QuoteMenuScope): () => void {
  const { latest } = scope;
  const copy: CopyMessage = (text, adjusted) => copySessionMessage(latest, text, adjusted);
  // A right press selects the word under it (macOS) before the menu event: only what was selected before it counts.
  let pressed: MenuPress | null = null;
  const press = (event: PointerEvent) => {
    if (event.button === 2) pressed = { selection: selectedMessageText(target.root, target.root.ownerDocument.getSelection()), at: cloneMenuSelection(target.root) };
  };
  const open = (event: MouseEvent) => {
    const current = latest.current.store;
    if (!current) return;
    // A link right-clicked with nothing selected before the press is selected first (@@@link-menu).
    const linkSelected = selectSessionMenuLink(event, latest.current.actions.phone, pressed);
    const before = linkSelected ? null : pressed;
    pressed = null;
    const { selection, at } = readMenuSelection(target.root, before);
    if (selection === null) return;
    const clicked = event.target instanceof Element ? event.target : null;
    const { actions: acts } = latest.current;
    if (selection === undefined && clicked?.closest('input,textarea,[contenteditable]')) return;
    const content = readSessionMenuMessage(current, target, clicked, selection);
    const { text, quotedFiles } = content;
    if (!text.trim() && !quotedFiles.length) return;
    // Whole-message copy keeps a snapshot; selected text can still be extended with handles.
    const selectionRange = androidMenuSelection(target.root, selection);
    event.preventDefault();
    event.stopPropagation();
    // Android's selection handles stay with the system: the copy menu keeps the range they adjust.
    if (selectionRange) {
      showSessionSelectionCopyMenu(event, target, current, scope, text, selection, selectionRange, copy);
      return;
    }
    if (before && selection === undefined) target.root.ownerDocument.getSelection()?.removeAllRanges();
    showSessionMessageMenu({ event, target, menuRoot, at, clicked, selection, current, acts, content, copy, scope });
  };
  const menuRoot = target.menuRoot ?? target.root;
  menuRoot.addEventListener('pointerdown', press, true);
  menuRoot.addEventListener('contextmenu', open);
  const unbindTouch = bindMessageQuoteTouchMenu(menuRoot, target.root, ({ x, y }) => {
    open(new MouseEvent('contextmenu', { clientX: x, clientY: y }));
  });
  return () => { menuRoot.removeEventListener('pointerdown', press, true); menuRoot.removeEventListener('contextmenu', open); unbindTouch(); };
}

function cloneMenuSelection(root: HTMLElement): Range | null {
  const current = root.ownerDocument.getSelection();
  return current?.rangeCount ? current.getRangeAt(0).cloneRange() : null;
}

function readMenuSelection(root: HTMLElement, before: MenuPress | null): MenuPress {
  return before ?? {
    selection: selectedMessageText(root, root.ownerDocument.getSelection()),
    at: cloneMenuSelection(root),
  };
}

function androidMenuSelection(root: HTMLElement, selection: string | undefined): Range | undefined {
  return selection !== undefined && Capacitor.getPlatform() === 'android'
    ? root.ownerDocument.getSelection()?.getRangeAt(0).cloneRange() : undefined;
}

function selectSessionMenuLink(event: MouseEvent, phone: boolean | undefined, pressed: MenuPress | null) {
  return !phone && pressed?.selection === undefined
    && selectLinkForMenu(event.target instanceof Element ? event.target.closest('a[href]') : null);
}

function copySessionMessage(latest: QuoteMenuScope['latest'], text: string, adjusted?: () => string | undefined): void {
  const t = latest.current.translate;
  void platform.writeClipboardText(adjusted?.()?.trim() ? adjusted()! : text).then(() => notifyCopied(t('transcript.copied'))).catch(error => {
    log.error({ error }, 'Message copy failed');
    toast({ title: t('session.copyFailed'), tier: 'error' });
  });
}

function readSessionMenuMessage(current: SessionQuoteStore, target: Target, clicked: Element | null, selection: string | undefined) {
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
  return { message, text, carried, unavailable, file, quotedFiles };
}

function showSessionSelectionCopyMenu(event: MouseEvent, target: Target, current: SessionQuoteStore, { latest, alive }: QuoteMenuScope,
  text: string, selection: string | undefined, selectionRange: Range, copy: CopyMessage): void {
  void showRendererContentMenu([{ id: 'copy', label: latest.current.translate(selection === undefined ? 'transcript.copyMessage' : 'transcript.copySelection') }], { x: event.clientX, y: event.clientY }, selectionRange).then(action => {
    if (alive.current && latest.current.store === current && action === 'copy') copy(text, selectionRange ? () => target.root.ownerDocument.getSelection()?.toString() : undefined);
  }).catch(error => log.error({ error }, 'Message copy menu failed'));
}

type SessionMessageMenuInput = {
  event: MouseEvent;
  target: Target;
  menuRoot: HTMLElement;
  at: Range | null;
  clicked: Element | null;
  selection: string | undefined;
  current: SessionQuoteStore;
  acts: SessionMessageActions;
  content: ReturnType<typeof readSessionMenuMessage>;
  copy: CopyMessage;
  scope: QuoteMenuScope;
};

function showSessionMessageMenu(input: SessionMessageMenuInput): void {
  const { event, target, menuRoot, clicked, selection, current, acts, content, copy, scope: { latest, alive } } = input;
  const { message, text, carried, quotedFiles } = content;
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
    ...sessionQuoteActions(input, source, quoteSender, usable),
    ...sessionCommentActions(input, usable),
    ...sessionLinkActions(link, anchor, usable, copy),
    ...sessionFileAndMessageActions(input, commands, pieces, usable),
  });
}

type GuardedAction = (act: () => void) => () => void;

function sessionFileAndMessageActions({ target, acts, content: { message, carried, file, unavailable } }: SessionMessageMenuInput,
  commands: ChatCommands | undefined, pieces: ReturnType<typeof sessionForwardPieces>, usable: GuardedAction) {
  return {
    ...(file && carried && !unavailable ? { onOpenFile: usable(() => openSentFile(file, carried, commands)) } : {}),
    ...(message.role === 'user' && !message.guguDelivery && acts.canEdit?.(target.itemId) ? { onEditMessage: usable(() => acts.onEdit?.(target.itemId)) } : {}),
    ...(acts.onForkSession ? { onForkSession: usable(acts.onForkSession) } : {}),
    ...(pieces ? { onForward: usable(() => openForward(pieces)) } : {}),
  };
}

function sessionQuoteActions({ current, selection, acts, content: { text, quotedFiles }, scope: { editor } }: SessionMessageMenuInput,
  source: ReturnType<typeof sessionMessageQuoteSource>, quoteSender: string, usable: GuardedAction) {
  // Quoted the way a chat quotes: a card above the composer, the source kept, the typed words untouched. The whole
  // message, or on a computer the selection, which is also commented on: 复制 · 引用 · 评论. A phone's selection is
  // copied only. A row with no durable source yet (still being written) cannot be quoted.
  return source && (selection === undefined || !acts.phone) ? {
    onQuoteToComposer: usable(() => {
      // A picture placed in the words is one of the files: the card shows it, so its place in the words goes.
      const words = selection ?? withoutFileImages(text, id => quotedFiles.some(quoted => quoted.source.kind === 'item' && quoted.source.itemId === id)).trim();
      setSessionQuote(current, { source, text: words, sender: quoteSender, ...(quotedFiles.length ? { files: quotedFiles } : {}) });
      editor.current?.focus('end');
    }),
  } : {};
}

function sessionCommentActions({
  selection, at, acts, current, target, content: { message }, scope: { latest },
}: SessionMessageMenuInput, usable: GuardedAction) {
  return selection !== undefined && at && !acts.phone ? {
    onCommentSelection: usable(() => openCommentLine({ kind: 'session', sessionId: current.sessionId }, at,
      target.root.closest<HTMLElement>('[data-chat-scroll]') ?? target.root, {
        kind: 'message', messageId: target.itemId, authorId: null, text: selection,
        authorName: target.sender?.() ?? latest.current.translate(message.role === 'user' ? 'globalSearch.you' : 'globalSearch.agent'),
      })),
  } : {};
}

function sessionLinkActions(link: string | null | undefined, anchor: HTMLAnchorElement | null | undefined,
  usable: GuardedAction, copy: CopyMessage) {
  return link ? {
    onCopyLink: usable(() => copy(link)),
    // The link's own click: a reference, a group file, a working-folder file and a web link each open their own way.
    onOpenLink: usable(() => anchor?.click()),
    ...(isWebLink(link) ? { onOpenLinkSystem: usable(() => { openWebLink(link, 'system'); }) } : {}),
  } : {};
}
