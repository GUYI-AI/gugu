import { useLayoutEffect, type MutableRefObject, type ReactNode } from 'react';
import { useObserver } from 'mobx-react-lite';
import { sessionAnnotations } from '../annotations/session-annotations';
import { SelectionChips } from '@/components/chat/SelectionChips';
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote';
import { InlineImageChip, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { fileImageLinks } from '@gugu/session-core/acp/inline-file-images';
import { renderMentionTokens } from '@renderer/lib/chat/render-mention-tokens';
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { useAttachmentObjectUrl } from '@/lib/attachmentBytes';
import { ComposerContextRow, MessageQuotePreview } from '@/components/chat/ChatComposerContextBands';

import { sessionPromptBody } from './session-message-quote';
import { useSelect } from '@/lib/selectStore';
import { quotedSessionPrompt, restoreSessionQuote, selectedDraft, sessionQuoteOf, sessionQuotes, setSessionQuote, type SessionQuoteDraft, type SessionSelection } from './session-quote-draft';

type RevealQuote = (reference: string) => void;

function previewOf(quote: SessionQuoteDraft | null, replace?: (next: SessionQuoteDraft | null) => void, reveal?: RevealQuote) {
  if (!quote) return null;
  if ('selections' in quote) return <SelectionChips<SessionSelection> items={quote.selections}
    remove={replace && (item => replace(selectedDraft(quote.selections.filter(q => q !== item), (quote.selections[0]?.number ?? 1) - 1)))}
    reveal={reveal && (item => reveal(messageQuoteLink(item.source)))} />;
  return <ComposerContextRow><MessageQuotePreview quote={{ senderName: quote.sender, content: quote.text.trim() || (quote.files ?? []).map(file => file.fileName).join(', '),
    ...(quote.files?.[0] ? { attachment: quote.files[0] } : {}) }} onClear={replace && (() => replace(null))} /></ComposerContextRow>;
}

/**
 * The task composer's words and its quote. A quote is the chat's card above the input, never text in it: a prompt that
 * comes back with its source block (retry, restore, a queued edit) shows the card again and only the typed words.
 */
export function useSessionPromptEditor<Edit extends { text: string }>(store: {
  sessionId: string; draftText: string; chatState: { uri?: string | null }; queuedPromptEdit: Edit | null;
  setDraftText(text: string): void; changeQueuedPromptEdit(text: string): void; finishQueuedPromptEdit(text: string | null): unknown;
}, editor: MutableRefObject<PromptEditorRef | null>, reveal?: RevealQuote) {
  const quote = useSelect(sessionQuotes, quotes => quotes.get(store) ?? null);
  useLayoutEffect(() => {
    const text = restoreSessionQuote(store, store.draftText);
    if (text === store.draftText) return;
    store.setDraftText(text);
    editor.current?.setText(text);
  }, [store, store.draftText, editor]);
  const selections = quote && 'selections' in quote ? quote.selections : null;
  const offset = useObserver(() => selections ? sessionAnnotations.forSession(store.sessionId).quoteOffset : 0);
  useLayoutEffect(() => {
    if (selections && selections[0]?.number !== offset + 1 && sessionQuotes.get().get(store) === quote) {
      setSessionQuote(store, selectedDraft(selections, offset));
    }
  }, [quote, selections, offset, store]);
  const editing = store.queuedPromptEdit;
  const queuedQuote = editing ? sessionQuoteOf(editing.text) : null;
  return {
    preview: editing ? previewOf(queuedQuote, next => store.changeQueuedPromptEdit(quotedSessionPrompt(sessionPromptBody(editing.text), next)), reveal)
      : previewOf(quote, next => setSessionQuote(store, next), reveal),
    queuedPromptEdit: editing ? { ...editing, text: sessionPromptBody(editing.text) } : null,
    changeQueuedPromptEdit: (text: string) => store.changeQueuedPromptEdit(quotedSessionPrompt(text, queuedQuote)),
    finishQueuedPromptEdit: (text: string | null) => { void store.finishQueuedPromptEdit(text === null ? null : quotedSessionPrompt(text, queuedQuote)); },
    renderQueuedPromptText: (text: string) => <>{previewOf(sessionQuoteOf(text))}{queuedPromptView(sessionPromptBody(text), store.chatState.uri ?? store.sessionId)}</>,
  };
}

/**
 * A queued prompt as the composer showed it: mentions by name (`renderMentionTokens`), each picture placed in the
 * words as its chip with the picture, and the files linked after the words (`readFileLinkLines`) by their names, never
 * their `gugu-file` links. Display only; editing it still edits the words as they will be sent.
 */
export function queuedPromptView(prompt: string, uri: string): ReactNode {
  const { text, files } = readFileLinkLines(prompt);
  const names = files.map(file => file.name).join(', ');
  if (!names) return wordsView(text, uri);
  return <>{wordsView(text, uri)}{text.trim() ? ' · ' : ''}{names}</>;
}

function wordsView(text: string, uri: string): ReactNode {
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
  const view = useAttachmentObjectUrl({ kind: 'item', itemId: file?.itemId ?? '' }, 'thumb', file !== null);
  return <InlineImageChip src={view.status === 'ready' ? view.objectUrl : null} title={title} />;
}
