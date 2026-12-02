import type { ChatMessage } from '@session-chat/model';
import type { MeasureCtx } from '@session-chat/core/define';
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

function naturalProcessWidth(item: ChatMessage, process: ChatMessage['conversationProcess'], ctx: MeasureCtx): number {
  if (!process) return 0;
  const naturalCtx = { ...ctx, width: Number.MAX_SAFE_INTEGER };
  const button = processButtonLayout(process, naturalCtx);
  const background = backgroundPillLayout(item.id, naturalCtx);
  return button.width + (background ? background.width + 19 : 0);
}

function headerSlots(
  name: ReturnType<typeof readableLabel> | null,
  senderName: string,
  ctx: MeasureCtx,
  { hasProcess, naturalProcess, metadataWidth, trailing }: {
    hasProcess: boolean;
    naturalProcess: number;
    metadataWidth: number;
    trailing: number;
  },
) {
  // The name and the process row lay out like flex items with flex-wrap: on one line when both fit at their natural
  // widths; otherwise the name keeps the first line (cut only when it is wider than the whole line) and the process row,
  // with the reply reference, moves to its own line below. ❌ Shrinking the name to make room: on a phone that left two or
  // three characters of it. The live timer is measured at its widest ('999h59m') so nothing moves as the clock ticks.
  const wrap = name !== null && hasProcess && name.width + naturalProcess + metadataWidth + trailing * 8 > ctx.width;
  const slots = (wrap ? 0 : Number(Boolean(name))) + trailing;
  const namePrefix = name && !wrap ? senderLabel(`${Array.from(senderName)[0] ?? ''}…`, ctx).width : 0;
  const gap = slots > 1 ? Math.min(8, Math.max(0, (ctx.width - naturalProcess - metadataWidth - namePrefix) / (slots - 1))) : 8;
  const nameWidth = name ? Math.min(name.width, wrap ? ctx.width : Math.max(0, ctx.width - naturalProcess - metadataWidth - Math.max(0, slots - 1) * gap)) : 0;
  const shown = name && (wrap || nameWidth > 0) ? name : null;
  return { shown, nameWidth, gap, wrap, gapWidth: Math.max(0, slots - 1) * gap };
}

function headerProcessSize(item: ChatMessage, process: ChatMessage['conversationProcess'], ctx: MeasureCtx) {
  if (!process) return { width: 0, height: 0 };
  const button = processButtonLayout(process, ctx);
  const background = backgroundPillLayout(item.id, ctx);
  return {
    width: Math.min(ctx.width, button.width + (background ? background.width + 19 : 0)),
    height: processRowHeight(item.id, process, ctx),
  };
}

/** Hover only changes paint. The inline metadata has the same measured geometry at rest. */
export function conversationHeaderLayout(item: ChatMessage, ctx: MeasureCtx, senderName: string) {
  const showName = conversationShowsName(item, item.conversationPreviousSpeaker, ctx.selfIdentity?.userId);
  const quote = Boolean(messageReplyReference(item));
  const process = item.role === 'assistant' ? item.conversationProcess : undefined;
  const separator = quote && process;
  const metadataWidth = (quote ? 18 : 0) + (separator ? 4 : 0);
  const naturalProcess = naturalProcessWidth(item, process, ctx);
  const trailing = Number(quote) + Number(Boolean(process)) + Number(Boolean(separator));
  const name = showName ? senderLabel(senderName, ctx) : null;
  const { shown, nameWidth, gap, wrap, gapWidth } = headerSlots(name, senderName, ctx, {
    hasProcess: Boolean(process), naturalProcess, metadataWidth, trailing,
  });
  const referenceInBubble = conversationReferenceInBubble(item, Boolean(shown));
  const processCtx = { ...ctx, width: Math.max(40, ctx.width - (wrap ? 0 : nameWidth) - metadataWidth - gapWidth) };
  const { width: processWidth, height: processHeight } = headerProcessSize(item, process, processCtx);
  const lineHeight = Math.max(processHeight, quote ? 18 : 0);
  return { name: shown, nameWidth, gap, wrap, processCtx, processWidth, referenceInBubble,
    height: !shown && !process ? 0 : (wrap ? shown!.height + lineHeight : Math.max(shown?.height ?? 0, lineHeight)) + 6 };
}
