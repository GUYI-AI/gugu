import { useSupportDm, supportAvatar } from '@/features/support/supportContext'
import { useMemo } from 'react'
import type { AgentDisplayStatus, ChatItem, GroupCollabSnapshot, MessageItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { Identity } from '../lib/displayIdentity'
import type { MemberProfileCardModel } from '../components/MemberProfileCard'
import { buildMemberProfileMap, toIdentityProfile } from '../components/memberProfileModels'
import { useStructurallyShared } from './useStructurallyShared'

/**
 * The profiles a chat's message rows draw their senders with, wherever its list is mounted. A room's come from its roster
 * (null: not read) and its agents' shown statuses; a direct chat's are the reader and the peer.
 * 每条新消息/每次会话行补丁都会重拼这张表;内容没变就沿用旧引用,否则每条可见气泡的 memo 都被打穿。
 */
export function useMessageMemberProfiles({ chat, userId, roster, agentStatuses, identitiesById, messages }: {
  chat: Pick<ChatItem, 'id' | 'kind' | 'peer_user_id'> | null | undefined
  userId: string | null | undefined
  roster: GroupCollabSnapshot | null
  agentStatuses: Record<string, AgentDisplayStatus>
  identitiesById: Readonly<Record<string, Identity>>
  messages: readonly MessageItem[]
}): Record<string, MemberProfileCardModel> {
  const support = useSupportDm(chat)
  return useStructurallyShared(useMemo((): Record<string, MemberProfileCardModel> => {
    if (chat && isRoomChat(chat.kind)) return buildMemberProfileMap(roster, identitiesById, agentStatuses, messages) // 退群成员的消息、@ 过的已退群成员也要有名字 (#5610/#2383)
    if (!chat || !userId) return {}
    const profiles: Record<string, MemberProfileCardModel> = {}
    const ownIdentity = identitiesById[userId]
    if (ownIdentity) profiles[userId] = toIdentityProfile(ownIdentity)
    const peerIdentity = identitiesById[chat.peer_user_id ?? '']
    const peerProfile = chat.peer_user_id && peerIdentity ? toIdentityProfile(peerIdentity, 'member', 'direct') : null
    if (peerProfile) profiles[peerProfile.id] = support ? {
      ...peerProfile, isSupport: true, displayName: support.name, avatar: supportAvatar, ownerUserId: null, guguNumber: null,
    } : peerProfile
    return profiles
  }, [agentStatuses, chat, identitiesById, messages, roster, support, userId]))
}
