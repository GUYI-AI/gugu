/**
 * @@@owner-notices - what an agent of mine says to me on its own (`message_send` to me) is written into its session, not
 * into a conversation, so no channel of my list announces it. The session directory every host keeps (this computer's
 * sessions, other machines', the phone's view of them) counts those not read yet: a count that rose is news, told on as
 * a message of that agent's conversation — the same switch, mute, banner and message card. The first reading of a machine
 * only notes where each session stands; a cached list is not news.
 */
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { liveDeviceSessions, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'

export type OwnerNotice = { sessionId: string; agentUserId: string; count: number; text: string; at: string }

const NOTICE_ID = 'owner-notice:'
/** A notice is no message of its conversation, so a tap on its notification has no message to open at. */
export const isOwnerNoticeId = (messageId: string): boolean => messageId.startsWith(NOTICE_ID)

export function ownerNoticeArrival(notice: OwnerNotice, chat: ChatItem): MessageArrival {
  return {
    id: `${NOTICE_ID}${notice.sessionId}:${notice.at}:${notice.count}`, chat_id: chat.id,
    // No message of the conversation: placed past what was read, so it is not taken for read.
    seq: Math.max(chat.next_message_seq, chat.last_read_seq + 1), sender_user_id: notice.agentUserId, created_at: notice.at,
    content_type: 'text', client_message_id: null, preview: notice.text, send_group_id: null, send_group_size: null, calls: true,
  }
}

type Standing = ReadonlyMap<string, { count: number; agent: string }>

export function watchOwnerNotices(at: {
  /** False: the agent's conversation is not in my list yet (its first message to me is what puts it there). */
  tell: (notice: OwnerNotice) => boolean
  /** Which agents have notices I have not read changed. */
  unreadChanged: () => void
}): { unread: () => ReadonlySet<string>; retry: () => void; stop: () => void } {
  const lists = new Map<string, readonly SessionpageSessionSummary[]>()
  const standings = new Map<string, Standing>()
  const waiting = new Map<string, OwnerNotice>()
  let unread: ReadonlySet<string> = new Set()
  const retry = (): void => { for (const [key, notice] of waiting) if (at.tell(notice)) waiting.delete(key) }
  const read = (): void => {
    let changed = false
    for (const [deviceId, { cached, sessions }] of Object.entries(liveDeviceSessions())) {
      if (cached || lists.get(deviceId) === sessions) continue
      const before = standings.get(deviceId)
      const next = new Map<string, { count: number; agent: string }>()
      for (const session of sessions) {
        const count = session.nativeOwnerNotificationUnreadCount, agent = session.agent?.userId
        if (count === undefined || !agent) continue
        next.set(session.conversationId, { count, agent })
        const key = `${deviceId}\n${session.conversationId}`
        if (count === 0) waiting.delete(key)
        else if (before && count > (before.get(session.conversationId)?.count ?? 0)) waiting.set(key, {
          sessionId: session.conversationId, agentUserId: agent, count, text: session.nativeLastMessage?.text ?? '',
          at: session.nativeLastMessage?.at ?? new Date().toISOString(),
        })
      }
      lists.set(deviceId, sessions)
      standings.set(deviceId, next)
      changed = true
    }
    if (!changed) return
    const now = new Set([...standings.values()].flatMap(standing => [...standing.values()].filter(one => one.count > 0).map(one => one.agent)))
    if (now.size !== unread.size || [...now].some(agent => !unread.has(agent))) { unread = now; at.unreadChanged() }
    retry()
  }
  read()
  const stop = subscribeDeviceSessions(read)
  return { unread: () => unread, retry, stop }
}
