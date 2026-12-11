import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import { replyRoleOf } from '@gugu/session-core/session-record/turn-reply';
import { processHookNotice } from '@session-chat/lib/hook-notice';
import type { ChatItem, ChatMessage } from '@session-chat/model';

/**
 * 这条是别的 agent 投递进来的，不是这里的人打的字（#4981）。
 *
 * owner 2026-09-06:「别的 agent 给这个 agent 发的信息其实也是通知，也不应该计入消息，
 * 更不应该有 stick 效果」。⇒ 它照旧显示（投递卡），但**不占「人刚发言」那个身份**：
 * 不触发底部预留把视图拽过去、「取回指令」也不会把别人的话塞进你的输入框。
 * 判据是 core 的 `isDeliveryEnvelope`：以信封开头的都算，读方一时读不出的那条也不冒充人说的话。
 */
export function isDeliveredFromAgent(item: ChatItem): boolean {
  if (item.kind !== 'message' || item.role !== 'user') return false;
  // The message presenter replaces the envelope with its body; the authenticated source remains here.
  return !!(item as ChatMessage).guguDelivery || isDeliveryEnvelope(item.text);
}

/** A spoken reply excludes the confirmed send bubbles projected by sent-replies.ts. */
function isSpoken(item: ChatItem): item is ChatMessage {
  return item.kind === 'message' && !item.id.includes(':sent:') && replyRoleOf(item) === 'spoken';
}

function confirmedSend(item: ChatItem): item is ChatMessage {
  return item.kind === 'message' && item.role === 'assistant' && item.id.includes(':sent:') && !!item.text.trim();
}

function isEmptyConversationMessage(item: ChatItem): boolean {
  return item.kind === 'message' && (!item.text.trim() || isGuguSilence(item.text));
}

function conversationStopReason(items: readonly ChatItem[]): ChatMessage | undefined {
  const last = items.findLast(item => !isEmptyConversationMessage(item));
  if (!last) return;
  const hook = processHookNotice(last);
  return hook?.hookName === 'Stop'
    ? { kind: 'message', id: `${last.id}:reason`, role: 'assistant', text: hook.body, conversationNarration: true, conversationTerminalReason: true }
    : undefined;
}

export function conversationReply(items: readonly ChatItem[], spoken = items.findLast(isSpoken)): ChatMessage | null {
  return items.findLast(confirmedSend) ?? spoken ?? null;
}

/** A confirmed send takes the reply slot. Earlier sends stay in bubbles and earlier spoken text stays in the process. */
export function conversationOutput(items: readonly ChatItem[], live = false): { reply: ChatMessage | null; said?: ChatMessage; sent: ChatMessage[]; rest: ChatItem[]; steps: ChatItem[]; silent: boolean; stopReason?: ChatMessage } {
  const spoken = items.findLast(isSpoken);
  const reply = conversationReply(items, spoken);
  // Owner 10-28: Each sent message is a visible bubble from this turn. ❌ Do not fold these bubbles into the collapsed process.
  const sent = items.filter((item): item is ChatMessage => item !== reply && confirmedSend(item));
  const out = new Set<ChatItem>([...sent, ...(reply ? [reply] : [])]);
  // 发出去的那条已经是气泡了:它的 message_send 调用 ❌ 在过程里再画一遍同一句话(MBP 验收 10-28「完成」出现两次)。
  const sentCalls = new Set([...out].map(item => /^(.*):sent:[^:]+$/.exec(item.id)?.[1]).filter((id): id is string => id !== undefined));
  const stopReason = reply || live ? undefined : conversationStopReason(items);
  // The agent's own last words, when a send took the reply slot: they stand in for the reply where the send folds away
  // into an A2A row the process line is kept out of (flatten, #2593). Otherwise they stay narration in `rest`.
  const said = reply === spoken ? undefined : spoken;
  return {
    reply,
    ...(said ? { said } : {}),
    sent,
    silent: !reply && items.some(item => item.kind === 'message' && isGuguSilence(item.text)),
    ...(stopReason ? { stopReason } : {}),
    rest: items.filter(item => !out.has(item) && !sentCalls.has(item.id)
      && !isEmptyConversationMessage(item))
      .map(item => isSpoken(item) ? { ...item, conversationNarration: true } : item),
    // A send still counts as work when its output is already in a bubble.
    steps: items.filter(item => (item.kind === 'tool' || 'toolCallId' in item)
      && item.kind !== 'subagent-done-tool-call' && item.kind !== 'background-command-done-tool-call'),
  };
}
