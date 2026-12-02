import type { Dispatch, SetStateAction } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { cloudReadTarget, writeRead } from '../lib/readWriter'
import { mergeMemberReadSeqs } from '@gugu/core/shared/ui/messageState'
import { readsWholeChat } from '@gugu/core/shared/ui/chatModels'
import { shareRows } from '../lib/chatProjectionAlgebra'

// @@@1888 — 「可见 ⇒ 已读」的唯一 chokepoint。此前水位推进散在 chat.tsx 的 5 个手工点（快照提交/
// realtime 主线/realtime 话题/openThread/sendMessage 两分支），每个 early-return 分支都要自己记得推
// ——#1886(话题)、whisper 分支全是「忘了的分支」。收口后:任何让消息上屏的代码路径一律调本函数族,
// 未守卫的 markChatReadUpTo 收为模块私有,新代码从此**没有**绕过守卫的出口。
//
// 守卫语义（对齐服务端 mark_read 的单调性,同时保护本地乐观 patch）：
//   seq <  known → 整个跳过:陈旧 seq(如开旧话题)绝不回拍本地水位、不发无谓 RPC——否则别处真有
//                  未读时 badge 假清零、下次 refetch 复活(#1886 的症状形态);
//   seq == known → 只补本地 patch；
//   seq >  known → 服务端 markRead + 本地 patch(原 markChatReadUpTo 语义)。
// extraPatch 供主线 realtime 到达顺带刷侧栏预览/时间(whisper 勿传:服务端预览就不含 whisper)。
export type PatchChat = (
  chatId: string,
  partial: Partial<ChatItem>,
  expectedReadStateVersion?: number,
) => void

export function patchChatRows(
  chats: ChatItem[],
  chatId: string,
  partial: Partial<ChatItem>,
  expectedReadStateVersion?: number,
): ChatItem[] {
  // A patch often writes what the row already says: that must not count as a new list for everyone subscribed to it.
  return shareRows(chats, chats.map((chat) => {
    if (chat.id !== chatId) return chat
    if (expectedReadStateVersion !== undefined && (chat.read_state_version ?? 0) !== expectedReadStateVersion) return chat
    return { ...chat, ...partial }
  }))
}

/** A DM on screen is read whole (readsWholeChat); groups and topics only up to what is visible at the tail. */
export function chatReadsWhole(chats: readonly ChatItem[], chatId: string): boolean {
  const kind = chats.find((c) => c.id === chatId)?.kind
  return !!kind && readsWholeChat(kind)
}

/** How far a read fact reaches: a DM (readsWholeChat) is read to its tail, every other chat up to what was seen. */
export function wholeReadSeq(chats: readonly ChatItem[], chatId: string, seenSeq: number): number {
  const chat = chats.find((c) => c.id === chatId)
  return chat && readsWholeChat(chat.kind) ? Math.max(seenSeq, chat.next_message_seq - 1) : seenSeq
}

/**
 * A message seen on screen moves the watermark. A DM clears its counters; another chat clears them only when its window is
 * confirmed at the tail (`tailConfirmed`) and the seen message is the last one (unreadAfterConfirm), as a send does;
 * otherwise it keeps them until the server's read revision refreshes the projection.
 */
export function advanceSeenReadWatermark(chats: ChatItem[], chatId: string, seenSeq: number, patchChat: PatchChat, tailConfirmed: boolean): void {
  const chat = chats.find((c) => c.id === chatId)
  const seq = wholeReadSeq(chats, chatId, seenSeq)
  if (chat && seq > chat.last_read_seq)
    advanceReadWatermark(chats, chatId, seq, patchChat, readsWholeChat(chat.kind) || tailConfirmed ? undefined : { first_unread: chat.first_unread, calls: chat.calls, first_call: chat.first_call })
}

export function advanceReadWatermark(
  chats: ChatItem[],
  chatId: string,
  seq: number,
  patchChat: PatchChat,
  extraPatch?: Partial<ChatItem>,
): void {
  if (seq < 0) return
  const current = chats.find((c) => c.id === chatId)
  const next = projectedReadWatermark(current, seq, extraPatch)
  if (!next) return
  if (next.shouldPersist) {
    markChatReadUpTo(chatId, seq)
  }
  patchChat(chatId, next.partial)
}

/**
 * 会话列表投影刚带回「当前正在看的群有新消息」时，先推进可见水位，确认到尾部才清红点；调用方落地后再写入。
 * 写不上时本地读位不回滚,由写入口在后端恢复时推上去(readWriter @@@read-reconcile)。
 */
export function prepareProjectedReadWatermark(
  chat: ChatItem,
  seq: number,
): { chat: ChatItem; persist: () => void } {
  const next = projectedReadWatermark(chat, seq)
  if (!next) return { chat, persist: () => undefined }
  return {
    chat: { ...chat, ...next.partial },
    persist: () => {
      if (next.shouldPersist) {
        markChatReadUpTo(chat.id, seq)
      }
    },
  }
}

function projectedReadWatermark(
  current: ChatItem | undefined,
  seq: number,
  extraPatch?: Partial<ChatItem>,
): {
  partial: Partial<ChatItem>
  shouldPersist: boolean
} | null {
  if (seq < 0) return null
  const known = current?.last_read_seq ?? 0
  if (seq < known) return null
  const shouldPersist = seq > known
  const optimisticVersion = (current?.read_state_version ?? 0) + (shouldPersist ? 1 : 0)
  return {
    shouldPersist,
    partial: {
      ...unreadAfterConfirm(current, seq),
      last_read_seq: seq,
      read_state_version: optimisticVersion,
      ...extraPatch,
    },
  }
}

/** Only a confirmed tail proves there are no main-stream messages left unread. */
function unreadAfterConfirm(current: ChatItem | undefined, seq: number): Partial<ChatItem> {
  const tail = (current?.next_message_seq ?? seq + 1) - 1
  if (seq >= tail) return { first_unread: null, calls: 0, first_call: null }
  // Seq is an ordering key, not an unread count: own/deleted/hidden messages leave gaps.
  // A partial window cannot identify the remaining unread set or its first message. Keep the
  // server's unread fields until the read revision refreshes that projection.
  return {}
}

// @@@1884 服务端水位推进（chat.mark_read,服务端单调只增）。模块私有:守卫在 advanceReadWatermark,
// 这里只管发 RPC——导出即给新代码留绕过守卫的后门(#1888 收口的全部意义就在堵死它)。
// 写不上 ❌ 回滚本地:本地读位是事实,写入口记下这条流,后端恢复时推上去(readWriter @@@read-reconcile)。
function markChatReadUpTo(chatId: string, seq: number): void {
  writeRead(cloudReadTarget(chatId, null, seq)).catch((err) => {
    console.error('[ChatStore] markRead failed', err)
  })
}

// @@@1888 — 一个话题的整窗落地(openThread 用):整窗替换但**保留乐观行**(seq<0 的在途发送,否则会吞掉发送失败态/重试
// affordance);竞态守卫:仅当仍停留在同会话同话题;水位经 #1904 chokepoint ToLatest 推进。
export function applyThreadSnapshot(input: {
  chatId: string
  rootId: string
  msgs: MessageItem[]
  chats: ChatItem[]
  activeChatId: () => string | null
  activeThreadRootId: () => string | null
  setThreadMessages: Dispatch<SetStateAction<MessageItem[]>>
  patchChat: (chatId: string, partial: Partial<ChatItem>) => void
}): void {
  if (input.activeChatId() !== input.chatId || input.activeThreadRootId() !== input.rootId) return
  input.setThreadMessages((prev) => {
    const optimistic = prev.filter((m) => m.seq < 0 && !input.msgs.some((s) => s.id === m.id))
    return optimistic.length ? [...input.msgs, ...optimistic] : input.msgs
  })
  // Thread reads use the stream-scoped owner. The legacy chat-level watermark must not
  // clear a mainline badge just because a thread has a higher global chat seq.
}

// #1529 — 对端读位的单调 reconcile(唯一实现,applyMessagesSnapshot 与无增量 heal 共用):同会话
// merge(在途旧快照不得把 realtime 已推进的水位回退成未读),换会话整体替换。
export function reconcileMemberReadSeqs(
  chatId: string,
  readSeqs: Record<string, number>,
  io: {
    memberReadSeqsChatRef: { current: string | null }
    setMemberReadSeqs: Dispatch<SetStateAction<Record<string, number>>>
  },
): void {
  const sameChat = io.memberReadSeqsChatRef.current === chatId
  io.memberReadSeqsChatRef.current = chatId
  io.setMemberReadSeqs((prev) => (sameChat ? mergeMemberReadSeqs(prev, readSeqs) : readSeqs))
}
