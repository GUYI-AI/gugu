import { messageQuoteLink, messageQuoteText, readMessageQuote, type MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote';
import { inferAttachmentKind, resolveFileMimeType, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels';
import { markdownLiteral } from '@gugu/core/shared/markdownLiteral';
import { fileLinkLine, readFileLinkLines, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import { createSelectStore, patch } from '@/lib/selectStore';

/**
 * A task composer's quote: shown as the chat's quote card above the input, sent as the prompt's leading source block.
 * `files` are the quoted message's own files: the card shows the first as a chat's card does (its picture, its name),
 * and the agent gets each as a link it can open.
 */
type WholeQuote = Readonly<{ source: MessageQuoteSource; text: string; sender: string; files?: readonly ParsedAttachment[] }>;
// A draft position belongs to the rendered message, not to its Markdown or to a particular mounted row.
export type QuoteAnchor = { itemId: string; start: number; raw: string };
export type SessionSelection = Readonly<{ source: MessageQuoteSource; text: string; sender: string; anchor?: QuoteAnchor; id: string }>;
export type SessionQuoteDraft = WholeQuote | { selections: readonly SessionSelection[] };
// Keyed by the composer's store, so a portal-mounted editor and the timeline menu reach the same quote; dropped on an
// account change like any account-scoped value (`createSelectStore`, the one subscription primitive).
export const sessionQuotes = createSelectStore<ReadonlyMap<object, SessionQuoteDraft>>(new Map(), { scope: 'account' });
export const getSessionQuote = (owner: object): SessionQuoteDraft | null => sessionQuotes.get().get(owner) ?? null;
export const setSessionQuote = (owner: object, quote: SessionQuoteDraft | null): void => patch(sessionQuotes, owner, quote ?? undefined);
export function selectedDraft(selections: readonly SessionSelection[]): SessionQuoteDraft | null {
  return selections.length ? { selections } : null;
}

export function addSessionSelection(owner: object, quote: Omit<SessionSelection, 'id'>): void {
  const held = getSessionQuote(owner);
  const selections = held && 'selections' in held ? held.selections : [];
  if (selections.some(item => item.anchor && item.anchor.itemId === quote.anchor?.itemId && item.anchor.start === quote.anchor.start
    && item.anchor.raw === quote.anchor.raw && messageQuoteLink(item.source) === messageQuoteLink(quote.source))) return;
  setSessionQuote(owner, { selections: [...selections, { ...quote, id: crypto.randomUUID() }] });
}

/** Finishing an older send must not erase a quote chosen while attachments were uploading. */
export function consumeSessionQuote(owner: object, sent: SessionQuoteDraft | null): void {
  const held = getSessionQuote(owner);
  if (held === sent) setSessionQuote(owner, null);
  else if (held && sent && 'selections' in held && 'selections' in sent) {
    setSessionQuote(owner, selectedDraft(held.selections.filter(item => !sent.selections.includes(item))));
  }
}

/** A folder file named in a task prompt's words (`fileLinkLines`), as a chat message's attachment. */
export function linkedFileAttachment(file: LinkedFolderFile): ParsedAttachment {
  return { kind: inferAttachmentKind({ name: file.name }), fileName: file.name, mimeType: resolveFileMimeType({ name: file.name }), sizeBytes: 0,
    source: { kind: 'item', itemId: file.itemId } };
}

/** A file as the agent reads it in a quote: its name, linked to where it can open it. */
function fileLine(file: ParsedAttachment): string {
  const name = markdownLiteral(file.fileName.replace(/[\r\n]+/g, ' '));
  if (file.source.kind === 'item') return fileLinkLine({ itemId: file.source.itemId, name: file.fileName });
  if (file.source.kind === 'session-file') return `[${name}](<${file.source.path}>)`;
  return name;
}

export function quotedSessionPrompt(text: string, quote: SessionQuoteDraft | null): string {
  if (!quote) return text;
  if ('selections' in quote) return quote.selections.map((item, i) =>
    messageQuoteText(item.source, item.text, item.sender, i + 1)).join('') + text;
  const excerpt = [quote.text.trim(), ...(quote.files ?? []).map(fileLine)].filter(Boolean).join('\n');
  return messageQuoteText(quote.source, excerpt, quote.sender) + text;
}

export function sessionQuoteOf(text: string): SessionQuoteDraft | null {
  const quoted = readMessageQuote(text);
  if (!quoted) return null;
  if (quoted.selections) return selectedDraft(quoted.selections.map(({ source, excerpt, sender }) =>
    ({ source, text: excerpt, sender, id: crypto.randomUUID() })));
  // The folder files `quotedSessionPrompt` linked after the words come back as files, so a returned prompt shows its card.
  const read = readFileLinkLines(quoted.excerpt);
  const files = read.files.map(linkedFileAttachment);
  return { source: quoted.source, text: read.text, sender: quoted.sender, ...(files.length ? { files } : {}) };
}
/** A sent prompt back in the composer (retry, restore, a failed send): its quote returns to the card, its words to the input. */
export function restoreSessionQuote(owner: object, text: string): string {
  const parsed = readMessageQuote(text);
  if (!parsed) return text;
  // An in-flight prompt returning unchanged still owns its precise, unsent DOM offsets.
  const current = getSessionQuote(owner);
  if (!current || quotedSessionPrompt(parsed.body, current) !== text) setSessionQuote(owner, sessionQuoteOf(text));
  return parsed.body;
}
