import { AGENT_FAILURE_REASONS, type AgentFailureReason } from '../agentQuotaReason'
import type { MessageItem } from '../types/chat'

// @@@system-notice 系统行用 client_message_id = `<种类>:<本条消息 id>:<载荷>`，核对中段来拒绝伪造。
// `content` 给旧客户端和 agent，也是未知种类的默认显示；实时与历史消息共用同一列。
// `member-joined` (#6386) 由 chat_members 触发器无发送者写入，带逗号分隔的入群者 id；话题里拉进人的那一行是
// `topic-member-joined`（另起一种：不认得它的旧客户端照原文显示，❌ 说成加入群聊）。
// `member-managed` 带操作者与对象，`webhook-changed` 带操作者。
// `group-rules` 带 `set`（原文在 content 中）或 `cleared`，`agent-flood` 只有本条消息 id。
// `turn-failure` 是宿主以失败 agent 的身份写入的 `AgentFailureReason`；`topic-opened` 二段式只带话题 chat id。

export type SystemNotice =
  | { kind: 'member-joined'; userIds: string[]; topic?: true }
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
    const ids = (kind: string) => payload(kind)?.split(',').filter((id) => id.length > 0) ?? []
    const userIds = ids('member-joined')
    if (userIds.length > 0) return { kind: 'member-joined', userIds }
    const topicIds = ids('topic-member-joined')
    if (topicIds.length > 0) return { kind: 'member-joined', userIds: topicIds, topic: true }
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

/** A row an older host wrote to say it holds messages for an agent that has not taken them yet; never drawn or counted.
 * Hosts write none now (the server records the wait, `waiting_agents`). Delete this and what leaves these rows out once
 * the backend has soft-deleted the stored ones and refuses the two reasons (R-glue-03, third step). */
export function isPendingDelivery(msg: NoticeRow): boolean {
  const reason = turnFailureReason(msg)
  return reason === 'notAdmitted' || reason === 'undelivered'
}

export const visibleDeliveryMessages = <T extends MessageItem>(messages: readonly T[]): T[] =>
  messages.filter(msg => !isPendingDelivery(msg))
