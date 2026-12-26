/**
 * @@@owner-notices - an explicit message to me lives in the agent's session. Compare unread sends by
 * identity: on reconnect a read and a new send can cancel out in the count. The first live list of
 * each machine is a silent baseline. Cached lists never announce messages or acknowledge reads.
 */
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { liveDeviceSessions, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'

type OwnerNotice = NonNullable<SessionpageSessionSummary['nativeOwnerNotifications']>[number] & {
  sessionId: string; agentUserId: string
}

export function ownerNoticeArrival(notice: OwnerNotice, chat: ChatItem): MessageArrival {
  return {
    id: notice.id, ownerNotice: true, chat_id: chat.id,
    // No IM sequence: place it past what was read for the common message alert policy.
    seq: Math.max(chat.next_message_seq, chat.last_read_seq + 1), sender_user_id: notice.agentUserId,
    created_at: new Date(notice.at).toISOString(), content_type: 'text', client_message_id: null,
    preview: notice.text, send_group_id: null, send_group_size: null, calls: true,
  }
}

type Unread = Map<string, Set<string>>

function unreadByAgent(lists: Iterable<readonly SessionpageSessionSummary[]>): Unread {
  const now: Unread = new Map()
  for (const sessions of lists) for (const session of sessions) {
    const agent = session.agent?.userId
    if (!agent || !session.nativeOwnerNotificationUnreadCount) continue
    let ids = now.get(agent)
    if (!ids) now.set(agent, ids = new Set<string>())
    for (const notice of session.nativeOwnerNotifications ?? []) ids.add(notice.id)
  }
  return now
}

// The old card may have been read on another device while we were offline.
function replacedCards(previous: Unread, now: Unread): Set<string> {
  const replaced = new Set<string>()
  for (const [agent, ids] of now) {
    const old = previous.get(agent)
    if (old?.size && ids.size && ![...old].some(id => ids.has(id))) replaced.add(agent)
  }
  return replaced
}

export function watchOwnerNotices(at: {
  /** False while the agent's conversation is missing from the list. */
  tell: (notice: OwnerNotice) => boolean
  unreadChanged: (replaced: ReadonlySet<string>) => void
}): { unread: (agent: string) => boolean; retry: () => void; stop: () => void } {
  const lists = new Map<string, readonly SessionpageSessionSummary[]>()
  // Keep identities across archive/restore. Only undelivered, still unread sends need their text.
  const seen = new Set<string>()
  const waiting = new Map<string, OwnerNotice>()
  let unread: Unread = new Map()
  const retry = (): void => { for (const [id, notice] of waiting) if (at.tell(notice)) waiting.delete(id) }
  const read = (): void => {
    let changed = false
    for (const [deviceId, { cached, sessions }] of Object.entries(liveDeviceSessions())) {
      if (cached || lists.get(deviceId) === sessions) continue
      const first = !lists.has(deviceId)
      lists.set(deviceId, sessions)
      changed = true
      for (const session of sessions) {
        const agentUserId = session.agent?.userId
        if (!agentUserId) continue
        for (const notice of session.nativeOwnerNotifications ?? []) {
          if (seen.has(notice.id)) continue
          seen.add(notice.id)
          if (!first) waiting.set(notice.id, { ...notice, sessionId: session.conversationId, agentUserId })
        }
      }
    }
    if (!changed) return
    const now = unreadByAgent(lists.values())
    for (const [id, entry] of waiting) if (!now.get(entry.agentUserId)?.has(id)) waiting.delete(id)
    const replaced = replacedCards(unread, now)
    const previous = unread
    unread = now
    if (replaced.size || now.size !== previous.size || [...now.keys()].some(agent => !previous.has(agent))) at.unreadChanged(replaced)
    retry()
  }
  read()
  const stop = subscribeDeviceSessions(read)
  return { unread: agent => unread.has(agent), retry, stop }
}
