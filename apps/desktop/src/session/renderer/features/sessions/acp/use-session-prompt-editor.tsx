import { useCallback, useLayoutEffect, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import { InlineImageChip, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { fileImageLinks } from '@gugu/session-core/acp/inline-file-images';
import { renderMentionTokens } from '@renderer/lib/chat/render-mention-tokens';
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import { useAttachmentObjectUrl } from '@/lib/attachmentBytes';
import { MessageQuotePreview } from '@/components/chat/ChatComposerContextBands';

import { sessionPromptBody } from './session-message-quote';
import { getSessionQuote, quotedSessionPrompt, restoreSessionQuote, sessionQuoteOf, setSessionQuote, subscribeSessionQuote, type SessionQuoteDraft } from './session-quote-draft';

// A chat's card: a quoted file shows as its picture and its name, as a reply to a file does in a group.
const previewOf = (quote: SessionQuoteDraft | null, onClear?: () => void) => quote
  ? <MessageQuotePreview quote={{ senderName: quote.sender, content: quote.text.trim() || (quote.files ?? []).map(file => file.fileName).join(', '),
    ...(quote.files?.[0] ? { attachment: quote.files[0] } : {}) }} onClear={onClear} /> : null;

/**
 * The task composer's words and its quote. A quote is the chat's card above the input, never text in it: a prompt that
 * comes back with its source block (retry, restore, a queued edit) shows the card again and only the typed words.
 */
export function useSessionPromptEditor<Edit extends { text: string }>(store: {
  sessionId: string; draftText: string; chatState: { uri?: string | null }; queuedPromptEdit: Edit | null;
  setDraftText(text: string): void; changeQueuedPromptEdit(text: string): void; finishQueuedPromptEdit(text: string | null): unknown;
}, editor: MutableRefObject<PromptEditorRef | null>) {
  const subscribe = useCallback((listener: () => void) => subscribeSessionQuote(store, listener), [store]);
  const snapshot = useCallback(() => getSessionQuote(store), [store]);
  const quote = useSyncExternalStore(subscribe, snapshot, snapshot);
  useLayoutEffect(() => {
    const text = restoreSessionQuote(store, store.draftText);
    if (text === store.draftText) return;
    store.setDraftText(text);
    editor.current?.setText(text);
  }, [store, store.draftText, editor]);
  const editing = store.queuedPromptEdit;
  const queuedQuote = editing ? sessionQuoteOf(editing.text) : null;
  return {
    preview: editing ? previewOf(queuedQuote, () => store.changeQueuedPromptEdit(sessionPromptBody(editing.text)))
      : previewOf(quote, () => setSessionQuote(store, null)),
    queuedPromptEdit: editing ? { ...editing, text: sessionPromptBody(editing.text) } : null,
    changeQueuedPromptEdit: (text: string) => store.changeQueuedPromptEdit(quotedSessionPrompt(text, queuedQuote)),
    finishQueuedPromptEdit: (text: string | null) => { void store.finishQueuedPromptEdit(text === null ? null : quotedSessionPrompt(text, queuedQuote)); },
    renderQueuedPromptText: (text: string) => <>{previewOf(sessionQuoteOf(text))}{queuedPromptView(sessionPromptBody(text), store.chatState.uri ?? store.sessionId)}</>,
  };
}

/**
 * A queued prompt as the composer showed it: mentions by name (`renderMentionTokens`), and each picture placed in the
 * words as its chip with the picture, not its `gugu-file` link. Display only; editing it still edits the words as they will be sent.
 */
export function queuedPromptView(text: string, uri: string): ReactNode {
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const link of fileImageLinks(text)) {
    nodes.push(renderMentionTokens(text.slice(at, link.index), uri), <QueuedImageChip key={link.index} href={link.href} title={link.label} />);
    at = link.index + link.length;
  }
  return nodes.length ? [...nodes, renderMentionTokens(text.slice(at), uri)] : renderMentionTokens(text, uri);
}

/** The picture is read the way a sent picture is: this device's copy of what it just sent, else the folder's thumbnail. */
function QueuedImageChip({ href, title }: { href: string; title: string }) {
  const file = parseGroupFileLink(href);
  const view = useAttachmentObjectUrl({ kind: 'item', itemId: file?.itemId ?? '', version: file?.version ?? 0 }, 'thumb', file?.version !== undefined);
  return <InlineImageChip src={view.status === 'ready' ? view.objectUrl : null} title={title} />;
}
