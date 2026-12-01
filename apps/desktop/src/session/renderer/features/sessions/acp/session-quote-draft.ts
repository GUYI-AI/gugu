import { messageQuoteText, readMessageQuote, type MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote';
import { inferAttachmentKind, resolveFileMimeType, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels';
import { groupFileLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import { markdownLiteral, readMarkdownLiteral } from '@gugu/core/shared/markdownLiteral';
import type { TurnFileRef } from '@gugu/session-core/session-record/contract';

/**
 * A task composer's quote: shown as the chat's quote card above the input, sent as the prompt's leading source block.
 * `files` are the quoted message's own files: the card shows the first as a chat's card does (its picture, its name),
 * and the agent gets each as a link it can open.
 */
export type SessionQuoteDraft = Readonly<{ source: MessageQuoteSource; text: string; sender: string; files?: readonly ParsedAttachment[] }>;
type State = { quote: SessionQuoteDraft | null; listeners: Set<() => void> };
const drafts = new WeakMap<object, State>();
function stateOf(owner: object): State {
  let state = drafts.get(owner);
  if (!state) { state = { quote: null, listeners: new Set() }; drafts.set(owner, state); }
  return state;
}

/** Keyed by the composer's store, so a portal-mounted editor and the timeline menu reach the same quote. */
export function getSessionQuote(owner: object): SessionQuoteDraft | null { return stateOf(owner).quote; }
export function subscribeSessionQuote(owner: object, listener: () => void): () => void {
  const state = stateOf(owner);
  state.listeners.add(listener);
  return () => { state.listeners.delete(listener); };
}
export function setSessionQuote(owner: object, quote: SessionQuoteDraft | null): void {
  const state = stateOf(owner);
  if (state.quote === quote) return;
  state.quote = quote;
  state.listeners.forEach(listener => listener());
}
/** Finishing an older send must not erase a quote chosen while attachments were uploading. */
export function consumeSessionQuote(owner: object, sent: SessionQuoteDraft | null): void {
  if (getSessionQuote(owner) === sent) setSessionQuote(owner, null);
}

/** A file a person attached to a task prompt, as a chat message's attachment (its folder version is its source). */
export function turnFileAttachment(file: TurnFileRef): ParsedAttachment {
  return {
    kind: inferAttachmentKind({ name: file.name, type: file.mimeType }), fileName: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes,
    source: { kind: 'item', itemId: file.itemId, version: file.version }, ...(file.imageDimensions ? { imageDimensions: file.imageDimensions } : {}),
  };
}

/** A file as the agent reads it in a quote: its name, linked to where it can open it. */
function fileLine(file: ParsedAttachment): string {
  const name = markdownLiteral(file.fileName.replace(/[\r\n]+/g, ' '));
  if (file.source.kind === 'item') return `[${name}](${groupFileLink(file.source.itemId, { version: file.source.version })})`;
  if (file.source.kind === 'session-file') return `[${name}](<${file.source.path}>)`;
  return name;
}

export function quotedSessionPrompt(text: string, quote: SessionQuoteDraft | null): string {
  if (!quote) return text;
  const excerpt = [quote.text.trim(), ...(quote.files ?? []).map(fileLine)].filter(Boolean).join('\n');
  return messageQuoteText(quote.source, excerpt, quote.sender) + text;
}

const FILE_LINE = /^\[((?:\\.|[^\]\\])*)\]\((gugu-file:\/\/[^\s)]+)\)$/;
export function sessionQuoteOf(text: string): SessionQuoteDraft | null {
  const quoted = readMessageQuote(text);
  if (!quoted) return null;
  // The folder files `quotedSessionPrompt` linked after the words come back as files, so a returned prompt shows its card.
  const lines = quoted.excerpt.split('\n');
  const files: ParsedAttachment[] = [];
  for (let line = lines.at(-1); line !== undefined; line = lines.at(-1)) {
    const match = FILE_LINE.exec(line);
    const link = match ? parseGroupFileLink(match[2]!) : null;
    if (!match || !link?.version) break;
    const fileName = readMarkdownLiteral(match[1]!);
    files.unshift({ kind: inferAttachmentKind({ name: fileName }), fileName, mimeType: resolveFileMimeType({ name: fileName }), sizeBytes: 0,
      source: { kind: 'item', itemId: link.itemId, version: link.version } });
    lines.pop();
  }
  return { source: quoted.source, text: lines.join('\n'), sender: quoted.sender, ...(files.length ? { files } : {}) };
}
/** A sent prompt back in the composer (retry, restore, a failed send): its quote returns to the card, its words to the input. */
export function restoreSessionQuote(owner: object, text: string): string {
  const quote = sessionQuoteOf(text);
  if (quote) setSessionQuote(owner, quote);
  return readMessageQuote(text)?.body ?? text;
}
