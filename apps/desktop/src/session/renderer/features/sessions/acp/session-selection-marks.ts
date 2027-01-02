import { getSessionQuote, sessionQuotes } from './session-quote-draft';
import { watchQuoteMarks } from '@/components/chat/quoteMarks';

/** Keep controls outside selectable, measured text. Only a mounted row with a live excerpt needs layout observers. */
export function mountSelectionMarks(owner: object, root: HTMLElement, bubble: HTMLElement, itemId: string) {
  const row = root.closest<HTMLElement>('[data-item-id]');
  if (!row) return;
  let cleanup: (() => void) | undefined;
  let previous: ReturnType<typeof getSessionQuote> = null;
  const sync = () => {
    const quote = getSessionQuote(owner);
    if (quote === previous) return;
    previous = quote;
    cleanup?.();
    cleanup = undefined;
    if (!quote || !('selections' in quote) || !quote.selections.some(q => q.anchor?.itemId === itemId)) return;
    cleanup = watchQuoteMarks(root, bubble, row, quote.selections, itemId);
  };
  sync();
  const unsubscribe = sessionQuotes.subscribe(sync);
  return () => { unsubscribe(); cleanup?.(); };
}
