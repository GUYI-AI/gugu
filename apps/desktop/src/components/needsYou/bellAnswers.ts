import type { Settlement } from '@gugu/session-core/session-record/contract'
import { agentOperationNoticeKey } from '@renderer/lib/stores/use-agent-installation-statuses'
import { sessionReading } from '@/lib/agent-wait/watch-status'
import type { NotificationEntry } from '@/lib/notification-center'
import type { NeedsYouHostList, NeedsYouSession } from './useNeedsYouSessions'

/** @@@bell-actions - which of a line's answers apply (BellActions.tsx draws them). */

/** What the list has seen while open, by entry key: an update started here, a permission asked, then answered. */
export type BellDone = 'updating' | 'asked' | PermissionAnswer
export type PermissionAnswer = 'allowed' | 'rejected' | 'handled'

/** The card an agent program's update is offered on (HarnessUpdateNotices), as its bell entry's key begins. */
const PROGRAM_CARD = `card:${agentOperationNoticeKey('')}`

/** The program whose update a card entry offers. */
export const programOf = ({ kind, key, detail }: NotificationEntry) =>
  kind === 'card' && detail && key.startsWith(PROGRAM_CARD) ? key.slice(PROGRAM_CARD.length, key.lastIndexOf('@')) : undefined

/** Every item of 「新的请求」 is listed under this one kind (lib/notification-center @@@request-kind). */
export const isRequest = (entry: NotificationEntry) => entry.kind === 'group-join-request'

/** The session a line is about, as its host lists it now; none when that host is not being read. */
export function listedSession(entry: NotificationEntry, hosts: readonly NeedsYouHostList[]): NeedsYouSession | undefined {
  const { deviceId, sessionId } = entry.agent ?? {}
  const host = hosts.find(item => item.deviceId === deviceId)
  const session = host?.sessions.find(item => item.conversationId === sessionId)
  if (!host || !session) return undefined
  return { deviceId: host.deviceId, machine: host.machine, local: host.local, phoneHost: host.phoneHost, session }
}

/** Whether that session is still stopped on this very wait; undefined: not known, or the line is not a wait. */
export function waitingOn(entry: NotificationEntry, row: NeedsYouSession | undefined): boolean | undefined {
  if (entry.tone !== 'needs_user' || !row) return undefined
  return sessionReading(row.session)?.status === 'needs_user' && !(Date.parse(row.session.lastInteractedAt ?? '') > entry.at)
}

/** A wait for an approval in a chat-UI session: only there can a permission be answered from outside its terminal. */
export const waitsForApproval = (entry: NotificationEntry, row: NeedsYouSession) =>
  !!waitingOn(entry, row) && row.session.runtime === 'acp' && sessionReading(row.session)?.detail === 'approval'

/** A permission the agent's runtime asks, answered with one of the two choices a line offers. */
export const answerable = (item: Settlement) => item.state === 'pending' && item.origin?.source === 'harness-permission'
  && ['allow_once', 'reject_once'].every(kind => item.options?.some(option => option.kind === kind))

export function answerOf({ state, optionId, options }: Settlement): PermissionAnswer {
  const kind = state === 'resolved' ? options?.find(option => option.optionId === optionId)?.kind : undefined
  if (kind?.startsWith('allow')) return 'allowed'
  return kind?.startsWith('reject') ? 'rejected' : 'handled'
}
