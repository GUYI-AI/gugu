import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import { replyRoleOf } from '@gugu/session-core/session-record/turn-reply';
import { processHookNotice } from '@session-chat/lib/hook-notice';
import type { ChatItem, ChatMessage } from '@session-chat/model';

/**
 * An assistant text the agent said itself: `replyRoleOf` (session-core, the one rule) says `spoken`, and it is not a
 * message_send projection (`:sent:`, drawn from a confirmed send by `sent-replies.ts`).
 */
function isSpoken(item: ChatItem): item is ChatMessage {
  return item.kind === 'message' && !item.id.includes(':sent:') && replyRoleOf(item) === 'spoken';
}

function confirmedSend(item: ChatItem, exclude?: ChatMessage | null): item is ChatMessage {
  return item.kind === 'message' && item.role === 'assistant'
    && item.id.includes(':sent:') && item !== exclude && !!item.text.trim();
}

function isEmptyConversationMessage(item: ChatItem): boolean {
  return item.kind === 'message' && (!item.text.trim() || isGuguSilence(item.text));
}

function conversationStopReason(items: readonly ChatItem[], reply: ChatMessage | null, live: boolean): ChatMessage | undefined {
  const last = items.findLast(item => !isEmptyConversationMessage(item));
  const hook = last && !reply && !live ? processHookNotice(last) : null;
  return last && hook?.hookName === 'Stop'
    ? { kind: 'message', id: `${last.id}:reason`, role: 'assistant', text: hook.body, conversationNarration: true, conversationTerminalReason: true }
    : undefined;
}

function conversationSteps(items: readonly ChatItem[]): ChatItem[] {
  // Sends count as work even when their output has moved to its own bubble. Narration never counts as a step.
  return items.filter(item => (item.kind === 'tool' || 'toolCallId' in item)
    && item.kind !== 'subagent-done-tool-call' && item.kind !== 'background-command-done-tool-call');
}

/**
 * The turn's outputs: the reply bubble, every message_send output as its own bubble (`sent`), and `rest` —
 * the process work that folds under the process line.
 *
 * Called after segmentation: the last spoken text is a bubble even while running.
 * A confirmed send overrides it. Earlier spoken texts remain process narration.
 */
export function conversationOutput(items: readonly ChatItem[], live = false): { reply: ChatMessage | null; said?: ChatMessage; sent: ChatMessage[]; rest: ChatItem[]; steps: ChatItem[]; silent: boolean; stopReason?: ChatMessage } {
  const spoken = items.filter(isSpoken);
  // A group reply can exist only as a confirmed message_send projection,
  // followed by [NO_REPLY]. Bind that delivered bubble to the process too.
  const delivered = items.findLast((item): item is ChatMessage => confirmedSend(item));
  const reply = delivered ?? spoken.at(-1) ?? null;
  // owner 10-28:message_send 发出去的那几条是这一轮的输出,各自一个气泡,❌ 折进过程里、展开才看得到。
  const sent = items.filter((item): item is ChatMessage => confirmedSend(item, reply));
  const out = new Set<ChatItem>([...sent, ...(reply ? [reply] : [])]);
  // 发出去的那条已经是气泡了:它的 message_send 调用 ❌ 在过程里再画一遍同一句话(MBP 验收 10-28「完成」出现两次)。
  const sentCalls = new Set([...out].map(item => /^(.*):sent:[^:]+$/.exec(item.id)?.[1]).filter((id): id is string => id !== undefined));
  const stopReason = conversationStopReason(items, reply, live);
  // The agent's own last words, when a send took the reply slot: they stand in for the reply where the send folds away
  // into an A2A row the process line is kept out of (flatten, #2593). Otherwise they stay narration in `rest`.
  const said = reply && reply !== spoken.at(-1) ? spoken.at(-1) : undefined;
  return {
    reply,
    ...(said ? { said } : {}),
    sent,
    silent: !reply && items.some(item => item.kind === 'message' && isGuguSilence(item.text)),
    ...(stopReason ? { stopReason } : {}),
    rest: items.filter(item => !out.has(item) && !sentCalls.has(item.id)
      && !isEmptyConversationMessage(item))
      .map(item => isSpoken(item) ? { ...item, conversationNarration: true } : item),
    steps: conversationSteps(items),
  };
}
