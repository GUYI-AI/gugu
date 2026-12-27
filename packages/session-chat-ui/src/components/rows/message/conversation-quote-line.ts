import type { MeasureCtx } from '@session-chat/core/define';
import { readableLabel } from '../readable-label';

/**
 * @@@conversation-quote-line - the message a bubble replies to, as one line at the top of that bubble: the chat bubble's
 * line (OneLineQuote `inline`, "sender: words", 12/18 type, 3px above and below, then a gap before the words). The row's
 * measure and the painted card read its size here; the host paints the line into the slot (`onQuoteLineMount`).
 * The numbers below copy the host's `inline` rules (apps/desktop/src/components/chat/one-line-quote.css, @@@conversation-quote-line):
 * a change on either side changes the other.
 */
export const QUOTE_LINE_HEIGHT = 24;
export const QUOTE_LINE_GAP = 4;
/** The line's padding (8 + 6), bar (2) and the gap after the bar (6). */
const QUOTE_LINE_CHROME = 22;
const SENDER_SHARE = 0.4;
const QUOTE_LINE_SLACK = 4;

export type ConversationQuoteLine = { sender: string | null; text: string; messageId?: string };

/** The width the line asks for, so a short reply's bubble widens to show it (up to the bubble's own cap). */
function quoteLineWidth(line: ConversationQuoteLine, ctx: MeasureCtx, inner: number): number {
  // The host writes the separator in the reader's language (": " or "："); the wider one is kept, so the words are never cut.
  const sender = line.sender ? readableLabel(`${line.sender}：`, ctx, Number.MAX_SAFE_INTEGER, 12, 18, 600).width : 0;
  const words = readableLabel(line.text, ctx, Number.MAX_SAFE_INTEGER, 12, 18).width;
  // Canvas and the painted line can differ by a pixel or two per run.
  return Math.min(inner, Math.ceil(QUOTE_LINE_CHROME + Math.min(sender, SENDER_SHARE * inner) + words) + QUOTE_LINE_SLACK);
}

/** The line as a bubble lays it out (null without a quote), and the height it adds above the words. */
export function quoteLineLayout(ctx: MeasureCtx, inner: number): (ConversationQuoteLine & { width: number }) | null {
  return ctx.quoteLine ? { ...ctx.quoteLine, width: quoteLineWidth(ctx.quoteLine, ctx, inner) } : null;
}
export function quoteLineRoom(ctx: MeasureCtx): number {
  return ctx.quoteLine ? QUOTE_LINE_HEIGHT + QUOTE_LINE_GAP : 0;
}
