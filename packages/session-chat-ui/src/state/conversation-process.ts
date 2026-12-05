import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import { replyRoleOf } from '@gugu/session-core/session-record/turn-reply';
import { processHookNotice } from '@session-chat/lib/hook-notice';
import type { ChatItem, ChatMessage } from '@session-chat/model';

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

/** A confirmed send takes the reply slot. Earlier sends stay in bubbles and earlier spoken text stays in the process. */
export function conversationOutput(items: readonly ChatItem[], live = false): { reply: ChatMessage | null; said?: ChatMessage; sent: ChatMessage[]; rest: ChatItem[]; steps: ChatItem[]; silent: boolean; stopReason?: ChatMessage } {
  const spoken = items.findLast(isSpoken);
  const reply = items.findLast(confirmedSend) ?? spoken ?? null;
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
