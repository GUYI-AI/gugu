import { AGENT_FAILURE_REASONS, type AgentFailureReason } from '../agentQuotaReason'
import type { MessageItem } from '../types/chat'

// @@@system-notice 系统行的结构:编在 client_message_id = `<种类>:<本条消息 id>:<载荷>`。
//
// content 是给旧客户端、agent 读的纯文本;界面认出种类就按自己的语言画,认不出就照 content 显示。
// 这一列本来就在 messages_view 与实时载荷里,所以不用加列、不用改 RPC。三段形式的中段必须等于本条消息 id:
// 别人自己发的消息伪造不出一条。
//  · member-joined(#6386,gugu-supabase 的 chat_members 触发器落,无发送者):载荷 = 入群者 id,逗号分隔。
//  · turn-failure(宿主替失败的 agent 落,发送者 = 那个 agent):载荷 = AgentFailureReason。
//  · topic-opened(服务端开话题时落):沿用它的 topic-opened:<话题 chat id>,不从文案猜话题身份。
//  · agent-flood(服务端自动调档时落,无发送者):agent-flood:<本条消息 id>,没有载荷。
//  · member-managed(服务端退群、移出、改管理员时落,无发送者):载荷 = 操作者与对象的 id。
//  · webhook-changed(服务端添加、停用、重新启用、删除群 Webhook 时落,无发送者):载荷 = 操作者 id。
//  · group-rules(agent 入群、群规改了时服务端落,无发送者,只悄悄发给那个 agent,GUYI-AI/gugu-dev#1992):
//    载荷 = set(content 是此刻生效的群规原文)或 cleared(这里现在没有群规)。

export type SystemNotice =
  | { kind: 'member-joined'; userIds: string[] }
  | { kind: 'turn-failure'; reason: AgentFailureReason }
  | { kind: 'topic-opened'; topicChatId: string }
  | { kind: 'agent-flood' }
  | { kind: 'member-managed' }
  | { kind: 'webhook-changed' }
  | { kind: 'group-rules'; cleared: boolean }
  | { kind: 'migration-placeholder' }

type NoticeRow = Pick<MessageItem, 'id' | 'content_type' | 'sender_user_id' | 'client_message_id'>

export function turnFailureMarker(messageId: string, reason: AgentFailureReason): string {
  return `turn-failure:${messageId}:${reason}`
}

export function parseSystemNotice(msg: NoticeRow): SystemNotice | null {
  if (msg.content_type !== 'system') return null
  if (msg.client_message_id?.startsWith('migration-placeholder:')) return { kind: 'migration-placeholder' }
  const payload = (kind: string) => {
    const head = `${kind}:${msg.id}:`
    return msg.client_message_id?.startsWith(head) ? msg.client_message_id.slice(head.length) : null
  }
  if (msg.sender_user_id === null) {
    const userIds = payload('member-joined')?.split(',').filter((id) => id.length > 0) ?? []
    if (userIds.length > 0) return { kind: 'member-joined', userIds }
    if (msg.client_message_id === `agent-flood:${msg.id}`) return { kind: 'agent-flood' }
    if (payload('member-managed')) return { kind: 'member-managed' }
    const rules = payload('group-rules')
    if (rules === 'set' || rules === 'cleared') return { kind: 'group-rules', cleared: rules === 'cleared' }
    return payload('webhook-changed') ? { kind: 'webhook-changed' } : null
  }
  const topicChatId = msg.client_message_id?.match(/^topic-opened:([^:]+)$/)?.[1]
  if (topicChatId) return { kind: 'topic-opened', topicChatId }
  const reason = AGENT_FAILURE_REASONS.find((known) => known === payload('turn-failure'))
  return reason ? { kind: 'turn-failure', reason } : null
}

/** The reason a turn-failure row carries; null for any other row. */
export function turnFailureReason(msg: NoticeRow): AgentFailureReason | null {
  const notice = parseSystemNotice(msg)
  return notice?.kind === 'turn-failure' ? notice.reason : null
}

/** A row saying the host holds messages for an agent that has not taken them yet (`agentInboxReader` notAdmitted,
 * `deviceCommandRuntime` undelivered). Not drawn: an undelivered one is said on the sender's own bubbles (deliveryWaits). */
export function isPendingDelivery(msg: NoticeRow): boolean {
  const reason = turnFailureReason(msg)
  return reason === 'notAdmitted' || reason === 'undelivered'
}

export function visibleDeliveryMessages<T extends MessageItem>(messages: readonly T[]): T[] {
  return messages.filter(msg => !isPendingDelivery(msg))
}

type WaitLine = Pick<MessageItem, 'id' | 'seq' | 'is_mine' | 'retracted_at' | 'thread_root_id' | 'content_type' | 'sender_user_id' | 'client_message_id' | 'readers' | 'delivery_blocks'>
/** undelivered: no running instance holds the agent, so waiting alone will not bring it. */
type DeliveryWait = 'undelivered'
export type HeldMessage = { wait: DeliveryWait; undeliveredTo: readonly string[] }
type Waiting = { message: WaitLine; agentId: string; rowSeq: number; wait: DeliveryWait }
type DeliveryRow = { seq: number; wait: DeliveryWait | null }

function latestDeliveryRows(messages: readonly WaitLine[]) {
  const rowsByThread = new Map<string | null, Map<string, DeliveryRow>>()
  for (const msg of messages) {
    const reason = turnFailureReason(msg)
    if (!msg.sender_user_id || !reason) continue
    const rows = rowsByThread.get(msg.thread_root_id ?? null) ?? new Map<string, DeliveryRow>()
    // The agent's newest row is what is true of it now.
    if ((rows.get(msg.sender_user_id)?.seq ?? 0) < msg.seq) rows.set(msg.sender_user_id, { seq: msg.seq, wait: reason === 'undelivered' ? 'undelivered' : null })
    rowsByThread.set(msg.thread_root_id ?? null, rows)
  }
  return rowsByThread
}

/** My messages an agent with a pending-delivery row in their line has not read yet (its precise read row or watermark). */
function waitingOn(messages: readonly WaitLine[], memberReadSeqs: Readonly<Record<string, number>>): Waiting[] {
  const rowsByThread = latestDeliveryRows(messages)
  const waiting: Waiting[] = []
  for (const message of messages) {
    if (!message.is_mine || message.seq <= 0 || message.retracted_at || message.content_type === 'system') continue
    for (const [agentId, row] of rowsByThread.get(message.thread_root_id ?? null) ?? []) {
      if (row.wait === null) continue
      if (message.readers?.includes(agentId) || (memberReadSeqs[agentId] ?? 0) >= message.seq) continue
      if (message.delivery_blocks?.some((block) => block.agent_user_id === agentId)) continue
      waiting.push({ message, agentId, rowSeq: row.seq, wait: row.wait })
    }
  }
  return waiting
}

/**
 * My messages still waiting on an agent: it has a pending-delivery row in their line that still holds one of its unread
 * messages from before the row, and this message wakes it (`wakes` = chat.message_agent_wakes, the host's own answer).
 * Reading a message takes it out; once the agent has read everything the row held, the row holds nothing more.
 */
export function deliveryWaits(
  messages: readonly WaitLine[],
  memberReadSeqs: Readonly<Record<string, number>>,
  wakes: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, HeldMessage> {
  const byLine = new Map<string, Waiting[]>()
  for (const wait of waitingOn(messages, memberReadSeqs)) {
    if (!wakes.get(wait.message.id)?.has(wait.agentId)) continue
    const key = JSON.stringify([wait.message.thread_root_id ?? null, wait.agentId])
    byLine.set(key, [...(byLine.get(key) ?? []), wait])
  }
  const held = new Map<string, HeldMessage>()
  for (const waits of byLine.values()) {
    if (!waits.some((wait) => wait.message.seq < wait.rowSeq)) continue
    for (const { message, wait, agentId } of waits) {
      held.set(message.id, { wait, undeliveredTo: [...(held.get(message.id)?.undeliveredTo ?? []), agentId] })
    }
  }
  return held
}
