import type { ChatMessage } from '@session-chat/model';
import type { MeasureCtx } from '@session-chat/core/define';
import type { UnitsView } from '@session-chat/state/flatten';
import { messageReceipt } from '@session-chat/state/message-presentation';

export function isConversationMessage(item: ChatMessage, ctx: Pick<MeasureCtx, 'theme'>): boolean {
  if (!ctx.theme.layout?.agentConversation || item.hookNotice || messageReceipt(item) || item.role === 'thought') return false;
  return !item.guguDelivery || item.guguDelivery.segments.every(segment => segment.facts?.route === 'chat' || segment.facts?.route === 'session-direct');
}

export function latestConversationBubbleId(units: UnitsView, ctx: Pick<MeasureCtx, 'theme'>): string | null {
  for (let i = units.length - 1; i >= 0; i--) {
    const unit = units.at(i);
    if (unit?.kind !== 'message') continue;
    const item = unit.data as ChatMessage;
    if (!isConversationMessage(item, ctx) || item.conversationPart === 'head'
      || item.conversationNarration || !hasConversationBody(item)) continue;
    const count = item.guguDelivery?.segments.length ?? 0;
    return count > 1 ? `${item.id}:batch-${count - 1}` : item.id;
  }
  return null;
}

/** Persist the reader's choice by actual message identity, not the mutable live/stored row prefix. */
export function conversationBubbleKey(item: ChatMessage): string {
  const batch = /:batch-\d+$/.exec(item.id)?.[0] ?? '';
  if (!batch && typeof item._meta?.guguClientMessageId === 'string') return `conversation-bubble:${item._meta.guguClientMessageId}`;
  const messageId = item.guguDelivery?.segments.length === 1 ? item.guguDelivery.segments[0]?.facts?.messageId : undefined;
  return `conversation-bubble:${messageId ?? (item.sourceItemId ? item.sourceItemId + batch : item.id)}`;
}

/** 气泡下面那排时间、复制、编辑的高(不含上面的间隙);没回话那一轮末尾的复制也是这一排(#1041)。 */
export const CONVERSATION_FOOTER_H = 16;

/** 折着的气泡下面那一行「展开全文」的高(UserMessageCard 画、ConversationMessage 量)。 */
export const CONVERSATION_EXPAND_H = 24;
/**
 * 过程里 agent 中途说的话(一行灰字,设计稿 0 号,❌ 一个气泡)和它下面那句统计。
 * 桌面按运行记录定稿 B(进展 15/23、最多折两行、统计 13/20、行与行之间一律 RUN_LOG_GAP);手机照旧(一行)。
 * 量和画都读这一份。
 */
export const RUN_LOG_GAP = 16;
const RUN_LOG = {
  phone: { narration: { size: 14, lineHeight: 20 }, narrationPadY: 6, narrationLines: 1, code: 12, stats: { size: 13, lineHeight: 20 }, rowPadY: 6 },
  desktop: { narration: { size: 15, lineHeight: 23 }, narrationPadY: 0, narrationLines: 2, code: 13, stats: { size: 13, lineHeight: 20 }, rowPadY: 3 },
} as const;
export const runLogType = (phone: boolean | undefined) => RUN_LOG[phone ? 'phone' : 'desktop'];

const NARRATION_LIMIT = 160;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const flatNarration = (text: string) => text.replace(/\s+/g, ' ');

// Measurement needs only the limit, not the grapheme boundary for painting.
export function narrationIsTruncated(text: string): boolean {
  return text.length > NARRATION_LIMIT && flatNarration(text).length > NARRATION_LIMIT;
}

export function conversationNarrationText(text: string): string {
  const flat = flatNarration(text);
  if (flat.length <= NARRATION_LIMIT) return flat;
  // Reserve one UTF-16 unit for the ellipsis. Back up if the first omitted unit is inside a grapheme.
  const end = graphemes.segment(flat).containing(NARRATION_LIMIT - 1)!.index;
  return flat.slice(0, end) + '…';
}

/**
 * 气泡下面那一行(时间、复制)画不画:没有正文不画;agent 一轮里拆出来的气泡只有收了口的最后一句画
 * (设计稿 0 号 tail,owner 10-28「中途的气泡平时不带操作行」)。人那一侧照旧都有。
 */
export function hasConversationActions(item: ChatMessage): boolean {
  if (!hasConversationBody(item)) return false;
  // 每条发送气泡保留悬停操作;去处由气泡底部显示。
  return !(item.role === 'assistant' && item.conversationPart === 'body' && !item.conversationTail && !item.sentTo);
}

/** 「收起全文」:读者展开过、又不是最新那条。展开标记只落在溢出的气泡上(「展开全文」只在溢出时出现,held-open 要求高过预览上限)。 */
export function conversationCanCollapse(item: ChatMessage, ctx: Pick<MeasureCtx, 'expanded' | 'latestConversationMessageId'>): boolean {
  return ctx.expanded(conversationBubbleKey(item)) && ctx.latestConversationMessageId !== item.id;
}

/**
 * The inline lane can contain hover actions or a collapse control (a quote sits in the bubble or the header).
 * A reply with trailing artifacts draws its controls in the separate last row.
 */
export function conversationTailLane(item: ChatMessage, canCollapse: boolean, phone = false): 'none' | 'blank' | 'ink' | 'held' {
  if (item.conversationActionsMoved) return 'none';
  if (canCollapse) return 'ink';
  if (phone) return 'none';
  if (hasConversationActions(item)) return 'blank';
  return item.conversationTailHeld && hasConversationBody(item) ? 'held' : 'none';
}

/** 对话布局里这条有没有要画的正文或附件:只有过程、一个字没回的那一轮没有气泡,也不留时间那一行。 */
function hasConversationBody(item: ChatMessage): boolean {
  return Boolean(item.streaming || item.text?.trim() || item.attachments?.length || item.annotations?.length || item.sentMessages?.length);
}

/** Horizontal padding of an inline code span in the progress line (each side). */
export const NARRATION_CODE_PAD_X = 4;

/** The collapsed progress line's parts: an inline `code` span is drawn in monospace, without its backticks. */
export function narrationParts(text: string): { text: string; code: boolean }[] {
  return text.split(/(`[^`]+`)/).filter(Boolean).map(part => part.length > 2 && part.startsWith('`') && part.endsWith('`')
    ? { text: part.slice(1, -1), code: true } : { text: part, code: false });
}
