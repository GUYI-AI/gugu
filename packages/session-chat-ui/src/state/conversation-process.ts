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
  const delivered = items.findLast((item): item is ChatMessage => item.kind === 'message'
    && item.role === 'assistant' && item.id.includes(':sent:') && !!item.text.trim());
  const reply = delivered ?? spoken.at(-1) ?? null;
  // owner 10-28:message_send 发出去的那几条是这一轮的输出,各自一个气泡,❌ 折进过程里、展开才看得到。
  const sent = items.filter((item): item is ChatMessage => item.kind === 'message' && item.role === 'assistant'
    && item.id.includes(':sent:') && item !== reply && !!item.text.trim());
  const out = new Set<ChatItem>([...sent, ...(reply ? [reply] : [])]);
  // 发出去的那条已经是气泡了:它的 message_send 调用 ❌ 在过程里再画一遍同一句话(MBP 验收 10-28「完成」出现两次)。
  const sentCalls = new Set([...out].map(item => /^(.*):sent:[^:]+$/.exec(item.id)?.[1]).filter((id): id is string => id !== undefined));
  const last = items.findLast(item => !(item.kind === 'message' && (!item.text.trim() || isGuguSilence(item.text))));
  const hook = last && !reply && !live ? processHookNotice(last) : null;
  const stopReason: ChatMessage | undefined = last && hook?.hookName === 'Stop'
    ? { kind: 'message', id: `${last.id}:reason`, role: 'assistant', text: hook.body, conversationNarration: true, conversationTerminalReason: true }
    : undefined;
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
      && !(item.kind === 'message' && (!item.text.trim() || isGuguSilence(item.text))))
      .map(item => isSpoken(item) ? { ...item, conversationNarration: true } : item),
    // 「N 步」数的是干的活:发消息的那几次调用算(它们不在 rest 里,画成了气泡),中途说的话不算 ——
    // 否则最后一句在跑完那一下先算进来再退出去,步数 3→4→3 跳一下(MBP 验收 10-28)。
    steps: items.filter(item => (item.kind === 'tool' || 'toolCallId' in item) && item.kind !== 'subagent-done-tool-call' && item.kind !== 'background-command-done-tool-call'),
  };
}
