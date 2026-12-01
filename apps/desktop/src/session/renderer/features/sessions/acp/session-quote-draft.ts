import { messageQuoteText, readMessageQuote, type MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote';

/** A task composer's quote: shown as the chat's quote card above the input, sent as the prompt's leading source block. */
export type SessionQuoteDraft = Readonly<{ source: MessageQuoteSource; text: string; sender: string }>;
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
export function quotedSessionPrompt(text: string, quote: SessionQuoteDraft | null): string {
  return quote ? messageQuoteText(quote.source, quote.text, quote.sender) + text : text;
}
export function sessionQuoteOf(text: string): SessionQuoteDraft | null {
  const quoted = readMessageQuote(text);
  return quoted ? { source: quoted.source, text: quoted.excerpt, sender: quoted.sender } : null;
}
/** A sent prompt back in the composer (retry, restore, a failed send): its quote returns to the card, its words to the input. */
export function restoreSessionQuote(owner: object, text: string): string {
  const quoted = readMessageQuote(text);
  if (quoted) setSessionQuote(owner, { source: quoted.source, text: quoted.excerpt, sender: quoted.sender });
  return quoted?.body ?? text;
}
