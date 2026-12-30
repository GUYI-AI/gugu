// @@@5856 「群里 agent 超过数量线 → 全员转 passive」那条系统消息的定位。
//
// 为什么要一个 hook 而不是每条系统消息各查一次:每个群**最多一条**台账(spec:只做一次),
// 所以一条线查一次就够。逐条消息去查等于把 O(1) 做成 O(n) 次往返。
import { useCallback, useEffect, useRef } from 'react'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { agentFloodNotice } from '@/lib/agentFloodAdjustments'
import { useReplica } from '@/lib/replica'

export function useAgentFloodNotice(
  chatId: string | null,
  /**
   * 这条线当前装着的消息。台账的答案只用来给「全员转被动」那一行挂按钮:装着的里面没有这种行,就不查
   * (❌ 每次切会话都查一次用不上的台账)。种类认不出的系统行也算(标记出现之前写下的通知)。
   * 自动调档的触发器是 AFTER INSERT ON chat_members,也就是你**刚加完第 6 个 agent、正看着这个群**
   * 的那一刻落的消息,spec 要的是「就在那条消息上一键全撤」。
   */
  messages: readonly Pick<MessageItem, 'id' | 'content_type' | 'sender_user_id' | 'client_message_id'>[] = [],
): {
  /** 承载「一键全撤」的那条系统消息 id;没有、还没读到或没读成都是 null(那条消息上不挂按钮)。 */
  noticeMessageId: string | null
  reload: () => void
} {
  const hasNoticeRow = messages.some(row => row.content_type === 'system' && (parseSystemNotice(row)?.kind ?? 'agent-flood') === 'agent-flood')
  // 按线分键:切会话那一帧拿到的就是这条线的读数,❌ 顶着上一条线的。
  const reading = useReplica(agentFloodNotice, chatId && hasNoticeRow ? [chatId] : null)
  // 取最后一条系统消息的 id:它变了就说明这条线上刚落了一条系统消息,台账值得再查一次(上次没读成的也靠这次补上)。
  // ❌ 不按 messages 整体做依赖 —— 那会让每一条普通消息都触发一次往返。
  let latestSystemMessageId: string | null = null
  for (let index = messages.length - 1; hasNoticeRow && index >= 0; index -= 1) {
    if (messages[index]!.content_type === 'system') { latestSystemMessageId = messages[index]!.id; break }
  }
  const seen = latestSystemMessageId
  // Only a system message landing on this chat since asks again (❌ a second ledger read per open): the first one that
  // makes the line readable is read by the subscription above.
  const shown = useRef<{ chatId: string | null; seen: string | null } | null>(null)
  useEffect(() => {
    const before = shown.current
    shown.current = { chatId, seen }
    if (chatId && seen && before?.chatId === chatId && before.seen && before.seen !== seen) void agentFloodNotice.refresh(chatId)
  }, [chatId, seen])

  return {
    noticeMessageId: reading.state === 'value' ? reading.value : null,
    reload: useCallback(() => { if (chatId) void agentFloodNotice.refresh(chatId) }, [chatId]),
  }
}
