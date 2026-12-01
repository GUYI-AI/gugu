import { useMemo, useRef } from 'react'
import { replaceEqualDeep } from '@tanstack/react-query'
import { shareRows } from '@/lib/chatProjectionAlgebra'
import { memoizeByReference } from '@/lib/memoizeByReference'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isOwnedAgentPeer, useOwnedAgentEntries } from '@/lib/ownedAgentConversation'
import { directoryRows, useDirectoryDevices, useLiveDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { useActivityPreviewText } from './useActivityPreviewText'
import { hasPreviewActivity } from '@gugu/session-core/session-record/preview-activity'
import { useChatStore } from '@/store/chatContext'
import { useOtherBuildAgent } from '@/lib/otherBuildAgents'

const EMPTY_SESSIONS: readonly SessionpageSessionSummary[] = []

/**
 * Ordinary replies keep their native journal; explicit owner notifications also light the numeric badge.
 * #1925 A direct chat with an agent of the other build on this computer is that build's: it is not listed here.
 */
export function useNativeAgentChats(chats: readonly ChatItem[]): ChatItem[] {
  const { identitiesById } = useChatStore('identitiesById')
  const otherBuild = useOtherBuildAgent()
  const directory = useLiveDeviceSessions()
  const devices = useDirectoryDevices()
  useOwnedAgentEntries()
  const activityText = useActivityPreviewText()
  const previousBuckets = useRef<Record<string, SessionpageSessionSummary[]>>({})
  // Group the directory once; unchanged buckets remain the same projection dependency.
  const sessionsByAgent = useMemo(() => {
    const byAgent: Record<string, SessionpageSessionSummary[]> = {}
    for (const row of directoryRows(devices, directory)) {
      const agentUserId = row.session.agent?.userId
      if (!agentUserId) continue
      ;(byAgent[agentUserId] ??= []).push(row.session)
    }
    for (const bucket of Object.values(byAgent)) {
      bucket.sort((a, b) => (b.lastInteractedAt ?? '').localeCompare(a.lastInteractedAt ?? ''))
    }
    return previousBuckets.current = replaceEqualDeep(previousBuckets.current, byAgent)
  }, [devices, directory])
  const project = useMemo(() => memoizeByReference((chat: ChatItem, sessions: readonly SessionpageSessionSummary[] | null): ChatItem => {
    if (sessions === null) return chat
    // Several conversations can belong to the same agent; the latest reply can be in an older task.
    const last = sessions.reduce<SessionpageSessionSummary['nativeLastMessage']>((latest, session) => {
      const candidate = session.nativeLastMessage
      return candidate && (!chat.conversation_cleared_at || Date.parse(candidate.at) >= Date.parse(chat.conversation_cleared_at)) && hasPreviewActivity(candidate) && (!latest || Date.parse(candidate.at) > Date.parse(latest.at)) ? candidate : latest
    }, undefined)
    const notifications = sessions[0]?.nativeOwnerNotificationUnreadCount ?? 0
    const withNotifications = notifications ? { ...chat, unread_count: chat.unread_count + notifications } : chat
    const newer = last && Date.parse(last.at) >= (chat.last_message_at ? Date.parse(chat.last_message_at) : 0)
    return newer ? { ...withNotifications, last_message_preview: activityText(last.activity) ?? last.text, last_message_at: last.at, last_message_notice: null } : withNotifications
  }), [activityText])
  const shared = useRef<ChatItem[]>([])
  const listed = chats.filter(chat => !((chat.kind === 'dm' || chat.kind === 'ai') && otherBuild(identitiesById[chat.peer_user_id ?? ''])))
  shared.current = shareRows(shared.current, listed.map(chat => project(chat,
    (chat.kind === 'dm' || chat.kind === 'ai') && isOwnedAgentPeer(chat.peer_user_id)
      ? sessionsByAgent[chat.peer_user_id ?? ''] ?? EMPTY_SESSIONS : null)))
  return shared.current
}
