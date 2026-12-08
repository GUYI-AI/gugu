import { agentFailureNeedsModelChoice } from '@gugu/core/shared/agentQuotaReason'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { turnFailureReason } from '@gugu/core/shared/ui/systemNotice'
import { isReplyFailure } from '@gugu/core/shared/replyFailure'

export type TurnFailureGroup = { count: number; recovered: boolean }
type TurnFailureMessage = MessageItem & { turnFailure?: TurnFailureGroup }

/** Render-only grouping. The stored rows, markers and retry command identities are untouched. */
export function projectTurnFailureMessages(messages: readonly MessageItem[]): TurnFailureMessage[] {
  const rows: Array<TurnFailureMessage | null> = []
  // Per agent and place, one folded row per set of people it answered: each person's answer keeps its own quote.
  const incidents = new Map<string, Map<string, number>>()
  const consecutive = new Map<string, { line: string; index: number }>()
  const pending = new Map<string, number[]>()
  for (const message of messages) {
    const line = JSON.stringify([message.chat_id, message.thread_root_id ?? null])
    const key = JSON.stringify([line, message.sender_user_id])
    const reason = message.retracted_at ? null : turnFailureReason(message)
    if (isReplyFailure(reason)) {
      const answered = incidents.get(key) ?? new Map<string, number>()
      const to = JSON.stringify([...(message.to_user_ids ?? [])].sort())
      const previous = answered.get(to)
      const count = previous === undefined ? 1 : rows[previous]!.turnFailure!.count + 1
      // Keep the latest position and timestamp, even when someone else spoke.
      if (previous !== undefined) rows[previous] = null
      answered.set(to, rows.length)
      incidents.set(key, answered)
      rows.push({ ...message, ...(count > 1 ? { reply_to_message_id: null } : {}), turnFailure: { count, recovered: false } })
      continue
    }
    if (reason && !agentFailureNeedsModelChoice(reason) && reason !== 'notAdmitted' && reason !== 'undelivered') {
      // Failed turns merge under the newest cause. What happened to a delivery is a fact about those messages: its own card.
      const groupKey = JSON.stringify([key, reason === 'deliveryRejected' || reason === 'outcomeUnknown' ? reason : 'turn'])
      const previous = consecutive.get(groupKey)
      if (previous) {
        rows[previous.index] = { ...message, turnFailure: { count: rows[previous.index]!.turnFailure!.count + 1, recovered: false } }
      } else {
        const index = rows.length
        rows.push({ ...message, turnFailure: { count: 1, recovered: false } })
        consecutive.set(groupKey, { line, index })
        pending.set(key, [...(pending.get(key) ?? []), index])
      }
      continue
    }
    if (message.content_type !== 'system') {
      for (const [entry, group] of consecutive) if (group.line === line) consecutive.delete(entry)
      if (!message.retracted_at && message.seq > 0 && message.local_send_state !== 'failed' && message.local_send_state !== 'sending') {
        for (const incident of incidents.get(key)?.values() ?? []) {
          rows[incident]!.turnFailure = { ...rows[incident]!.turnFailure!, recovered: true }
        }
        incidents.delete(key)
        for (const index of pending.get(key) ?? []) rows[index]!.turnFailure = { ...rows[index]!.turnFailure!, recovered: true }
        pending.delete(key)
      }
    }
    rows.push(message)
  }
  return rows.filter((row): row is TurnFailureMessage => row !== null)
}
