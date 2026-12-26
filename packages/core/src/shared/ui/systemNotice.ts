import { AGENT_FAILURE_REASONS, type AgentFailureReason } from '../agentQuotaReason'
import type { MessageItem } from '../types/chat'

// @@@system-notice 系统行用 client_message_id = `<种类>:<本条消息 id>:<载荷>`，核对中段来拒绝伪造。
// `content` 给旧客户端和 agent，也是未知种类的默认显示；实时与历史消息共用同一列。
// `member-joined` (#6386) 由 chat_members 触发器无发送者写入，带逗号分隔的入群者 id。
// `member-managed` 带操作者与对象，`webhook-changed` 带操作者。
// `group-rules` 带 `set`（原文在 content 中）或 `cleared`，`agent-flood` 只有本条消息 id。
// `turn-failure` 是宿主以失败 agent 的身份写入的 `AgentFailureReason`；`topic-opened` 二段式只带话题 chat id。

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

export const turnFailureMarker = (messageId: string, reason: AgentFailureReason): string =>
  `turn-failure:${messageId}:${reason}`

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
  const failure = payload('turn-failure')
  const reason = AGENT_FAILURE_REASONS.find((known) => known === failure)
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

export const visibleDeliveryMessages = <T extends MessageItem>(messages: readonly T[]): T[] =>
  messages.filter(msg => !isPendingDelivery(msg))

type WaitLine = Pick<MessageItem, 'id' | 'seq' | 'is_mine' | 'retracted_at' | 'thread_root_id' | 'content_type' | 'sender_user_id' | 'client_message_id' | 'readers' | 'delivery_blocks'>
/** undelivered: no running instance holds the agent, so waiting alone will not bring it. */
export type HeldMessage = { wait: 'undelivered'; undeliveredTo: readonly string[] }
type Waiting = { message: WaitLine; agentId: string; rowSeq: number }
type DeliveryRow = { seq: number; undelivered: boolean }

function latestDeliveryRows(messages: readonly WaitLine[]) {
  const rowsByThread = new Map<string | null, Map<string, DeliveryRow>>()
  for (const msg of messages) {
    const reason = turnFailureReason(msg)
    if (!msg.sender_user_id || !reason) continue
    const thread = msg.thread_root_id ?? null
    const rows = rowsByThread.get(thread) ?? new Map<string, DeliveryRow>()
    // The agent's newest row is what is true of it now.
    if ((rows.get(msg.sender_user_id)?.seq ?? 0) < msg.seq) rows.set(msg.sender_user_id, { seq: msg.seq, undelivered: reason === 'undelivered' })
    rowsByThread.set(thread, rows)
  }
  return rowsByThread
}

function waitingLines(messages: readonly WaitLine[], memberReadSeqs: Readonly<Record<string, number>>, wakes: ReadonlyMap<string, ReadonlySet<string>>) {
  const rowsByThread = latestDeliveryRows(messages)
  const byLine = new Map<string, Waiting[]>()
  for (const message of messages) {
    if (!message.is_mine || message.seq <= 0 || message.retracted_at || message.content_type === 'system') continue
    const thread = message.thread_root_id ?? null
    for (const [agentId, row] of rowsByThread.get(thread) ?? []) {
      if (!row.undelivered || !wakes.get(message.id)?.has(agentId)) continue
      if (message.readers?.includes(agentId) || (memberReadSeqs[agentId] ?? 0) >= message.seq) continue
      if (message.delivery_blocks?.some((block) => block.agent_user_id === agentId)) continue
      const key = JSON.stringify([thread, agentId])
      const line = byLine.get(key) ?? []
      line.push({ message, agentId, rowSeq: row.seq })
      byLine.set(key, line)
    }
  }
  return byLine.values()
}

/**
 * My messages still waiting on an agent: it has a pending-delivery row in their line that still holds one of its unread
 * messages from before the row, and this message wakes it (`wakes` = chat.message_agent_wakes, the host's own answer).
 * A bot is never waited for (gugu-dev#2745): no instance holds it, it reads when it connects.
 * Reading a message takes it out; once the agent has read everything the row held, the row holds nothing more.
 */
export function deliveryWaits(
  messages: readonly WaitLine[],
  memberReadSeqs: Readonly<Record<string, number>>,
  wakes: ReadonlyMap<string, ReadonlySet<string>>,
  bots: ReadonlySet<string>,
): Map<string, HeldMessage> {
  const held = new Map<string, HeldMessage>()
  for (const waits of waitingLines(messages, memberReadSeqs, wakes)) {
    if (!waits.some((wait) => wait.message.seq < wait.rowSeq)) continue
    for (const { message, agentId } of waits) {
      if (bots.has(agentId)) continue
      held.set(message.id, { wait: 'undelivered', undeliveredTo: [...(held.get(message.id)?.undeliveredTo ?? []), agentId] })
    }
  }
  return held
}
