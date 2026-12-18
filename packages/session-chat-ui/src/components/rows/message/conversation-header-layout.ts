import type { ChatMessage } from '@session-chat/model';
import type { MeasureCtx } from '@session-chat/core/define';
import { conversationGaps } from '@session-chat/core/spacing';
import { conversationReferenceInBubble, conversationShowsName, messageReplyReference } from '@session-chat/state/conversation-density';
import { readableLabel } from '../readable-label';
import { processButtonLayout, processRowHeight, backgroundPillLayout } from './process-row-layout';

// @@@sender-label-once — a sender line is laid out again for every measure of its row. Unwrapped, the label depends on its
// text, the theme and the font epoch alone, so the most recently asked keep theirs.
const SENDER_LABELS_KEPT = 4096;
const senderLabels = new WeakMap<MeasureCtx['theme'], Map<string, ReturnType<typeof readableLabel>>>();
function senderLabel(text: string, ctx: MeasureCtx): ReturnType<typeof readableLabel> {
  let kept = senderLabels.get(ctx.theme);
  if (!kept) senderLabels.set(ctx.theme, kept = new Map());
  const key = `${ctx.measureEpoch ?? 0}\n${text}`;
  const label = kept.get(key) ?? readableLabel(text, ctx, Number.MAX_SAFE_INTEGER, 12, 18, 650);
  kept.delete(key);
  if (kept.size >= SENDER_LABELS_KEPT) kept.delete(kept.keys().next().value!);
  kept.set(key, label);
  return label;
}

function processWithBackgroundWidth(itemId: string, process: ChatMessage['conversationProcess'], ctx: MeasureCtx, available = Infinity): number {
  if (!process) return 0;
  const button = processButtonLayout(process, ctx);
  const background = backgroundPillLayout(itemId, ctx);
  return Math.min(available, button.width + (background ? background.width + 19 : 0));
}

/** Hover only changes paint. The inline metadata has the same measured geometry at rest. */
export function conversationHeaderLayout(item: ChatMessage, ctx: MeasureCtx, senderName: string) {
  const quote = Number(Boolean(messageReplyReference(item)));
  const process = item.role === 'assistant' ? item.conversationProcess : undefined;
  const hasProcess = Number(Boolean(process));
  const separator = quote * hasProcess;
  const metadataWidth = quote * 18 + separator * 4;
  const naturalProcess = processWithBackgroundWidth(item.id, process, { ...ctx, width: Number.MAX_SAFE_INTEGER });
  const trailing = quote + hasProcess + separator;
  const name = conversationShowsName(item, item.conversationPreviousSpeaker, ctx.selfIdentity?.userId) ? senderLabel(senderName, ctx) : null;
  // A wrapped process and quote keep their own line so the sender name can use the whole first line.
  const remaining = ctx.width - naturalProcess - metadataWidth;
  const wrap = name !== null && hasProcess !== 0 && name.width + naturalProcess + metadataWidth + trailing * 8 > ctx.width;
  const gaps = Math.max(0, trailing + Number(Boolean(name)) - Number(wrap) - 1);
  const namePrefix = name && !wrap ? senderLabel(`${Array.from(senderName).at(0) ?? ''}…`, ctx).width : 0;
  const gap = gaps > 0 ? Math.min(8, Math.max(0, (remaining - namePrefix) / gaps)) : 8;
  // Canvas and the WebView can disagree on glyph widths. Reserve space for metadata and let the browser size the name.
  const nameLimit = wrap ? ctx.width : Math.max(0, remaining - gaps * gap);
  const nameWidth = name ? Math.min(name.width, nameLimit) : 0;
  const shown = wrap || nameWidth > 0 ? name : null;
  const processCtx = { ...ctx, width: Math.max(40, ctx.width - (wrap ? 0 : nameWidth) - metadataWidth - gaps * gap) };
  const processWidth = processWithBackgroundWidth(item.id, process, processCtx, processCtx.width);
  const lineHeight = Math.max(process ? processRowHeight(item.id, process, processCtx) : 0, quote * 18);
  const nameHeight = shown?.height ?? 0;
  const gapBelow = conversationGaps(ctx.theme.layout?.phone).header;
  return { name: shown, nameWidth, nameLimit, gap, gapBelow, wrap, processCtx, processWidth,
    referenceInBubble: conversationReferenceInBubble(item, Boolean(shown)),
    height: shown || process ? (wrap ? nameHeight + lineHeight : Math.max(nameHeight, lineHeight)) + gapBelow : 0 };
}
