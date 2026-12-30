import { messageBlocks } from '@session-chat/state/message-presentation';
import { CITATION_GAP } from '@session-chat/lib/message-citation';
import { annotationBodyLayout } from './MessageAnnotations';
import { conversationDestinationLayout } from './conversation-destination';
import { proseLinesHeight } from '@session-chat/components/rows/markdown/html/layout';
import type { MeasureCtx } from '@session-chat/core/define';
import { layoutBlockStack } from '@session-chat/core/layout/block-stack';
import type { ChatMessage } from '@session-chat/model';
import { isMessageEditing, messageEditorMetrics } from './message-editor-metrics';
import { inputSendStatusHeight } from './InputSendStatus';
import { sentBodiesLayout } from './SentMessageBodies';
import { quoteLineLayout, quoteLineRoom } from './conversation-quote-line';
import {
  actionGap, attachStripHeight, effectiveMessageVars, messageAttachmentGap, userAvailableWidth, userInnerWidth,
  userMessageActionsHeight, type MessageVars,
} from './metrics';

/** Both typed and delivered inputs use the same measured user-message body. */
export function measureUserMessage(item: ChatMessage, ctx: MeasureCtx, baseVars: MessageVars): number {
  const editing = !item.guguDelivery && isMessageEditing(item.id, ctx);
  return userBubbleBottom(item, ctx, baseVars) + inputSendStatusHeight(item)
    + (editing ? 0 : userMessageActionsHeight(effectiveMessageVars(baseVars, ctx.theme.layout), actionGap(ctx.theme.layout)));
}

/** Where the bubble as drawn ends below the top of the message card (its attachments sit above it). */
function userBubbleBottom(item: ChatMessage, ctx: MeasureCtx, baseVars: MessageVars): number {
  const vars = effectiveMessageVars(baseVars, ctx.theme.layout);
  const available = userAvailableWidth(ctx.width, ctx.theme.layout);
  if (!item.guguDelivery && isMessageEditing(item.id, ctx)) {
    return attachStripHeight(item.attachments, available, vars) + messageEditorMetrics(ctx.editingMessage!.text, ctx).height;
  }
  const inner = userInnerWidth(available, vars);
  const destination = conversationDestinationLayout(item, ctx, inner);
  const body = userBubbleBody(item, ctx, inner);
  const attachGap = messageAttachmentGap(vars, ctx.theme.layout, body !== null);
  const strip = attachStripHeight(item.attachments, available, { attachGap });
  // 没有正文就没有气泡(UserMessageCard);还在流、一个字没到的除外,那时先占一行。
  if (!body) return strip + (item.attachments?.length ? destination?.height ?? 0 : 0);
  const cap = ctx.expandedId === item.id ? vars.expandedMaxH : vars.collapsedMaxH;
  return strip + Math.min(body.height + 2 * vars.userCardPadY + 2 * vars.cardBorder, cap) + (destination?.height ?? 0);
}

// The row and the painted card can have different expansion states during a tween.
// Both use the same source blocks and the same rules for the unfolded body.
export function userBubbleBody(item: ChatMessage, ctx: MeasureCtx, inner: number) {
  const bodies = item.receivedMessages ?? item.sentMessages;
  const sent = bodies?.length ? sentBodiesLayout(bodies, ctx, inner) : null;
  const annotations = !sent && item.annotations?.length ? annotationBodyLayout(item.annotations, ctx, inner) : null;
  const parsed = messageBlocks(item, ctx.caches);
  const blocks = sent ? [] : parsed;
  const stack = blocks.length ? layoutBlockStack(blocks, { ...ctx, width: inner }, { isCollapsed: ctx.isCollapsed }) : null;
  if (!sent && !stack && !annotations && !item.streaming) return null;
  const notes = annotations?.height ?? 0;
  const height = sent?.height ?? (stack || notes
    ? notes + (notes && stack?.height ? CITATION_GAP : 0) + (stack?.height ?? 0)
    : ctx.theme.fonts.body.lineHeight);
  // The quote line sits above the words, inside the bubble (@@@conversation-quote-line).
  return { height: height + quoteLineRoom(ctx), sent, annotations, parsed, stack, quote: quoteLineLayout(ctx, inner) };
}

export function estimateUserMessage(item: ChatMessage, ctx: MeasureCtx, baseVars: MessageVars): number {
  const vars = effectiveMessageVars(baseVars, ctx.theme.layout);
  const available = userAvailableWidth(ctx.width, ctx.theme.layout);
  const attachments = attachStripHeight(item.attachments, available, vars) + inputSendStatusHeight(item);
  if (!item.guguDelivery && isMessageEditing(item.id, ctx)) {
    return attachments + messageEditorMetrics(ctx.editingMessage!.text, ctx).height;
  }
  if (item.annotations?.length) return measureUserMessage(item, ctx, baseVars);
  if (!item.text.trim()) return attachments
    + (item.attachments?.length ? conversationDestinationLayout(item, ctx, userInnerWidth(available, vars))?.height ?? 0 : 0)
    + userMessageActionsHeight(vars, actionGap(ctx.theme.layout));
  const lines = Math.max(1, Math.ceil(item.text.length / 60));
  const fullHeight = proseLinesHeight(lines, ctx.theme) + quoteLineRoom(ctx) + 2 * vars.userCardPadY + 2 * vars.cardBorder;
  const cap = ctx.expandedId === item.id ? vars.expandedMaxH : vars.collapsedMaxH;
  return attachments + Math.min(fullHeight, cap) + (conversationDestinationLayout(item, ctx, userInnerWidth(available, vars))?.height ?? 0) + userMessageActionsHeight(vars, actionGap(ctx.theme.layout));
}
