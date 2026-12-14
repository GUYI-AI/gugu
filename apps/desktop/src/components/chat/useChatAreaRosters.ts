import { useMemo } from 'react'
import { buildGroupRosterCandidates } from '@/lib/mention'
import { useRosters } from '@/lib/rosterChanges'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { topicMentionCandidates } from './topicMentionModels'

type Identities = Parameters<typeof buildGroupRosterCandidates>[1] & Parameters<typeof topicMentionCandidates>[3]

/**
 * The rosters a conversation surface reads. Who the main composer can name = this line's own roster; in a topic also the
 * people of its source line (named is pulled in; the server's trigger only takes members of the source line). And the
 * first-agent tour's "am I still alone in this group": the group's roster, read only while the tour may show (`tourChatId`).
 */
export function useChatAreaRosters({ activeChat, snapshot, identitiesById, tourChatId }: {
  activeChat: { id: string; kind: string; source_chat_id?: string | null } | null | undefined
  snapshot: Pick<GroupCollabSnapshot, 'humans' | 'agents'> | null
  identitiesById: Identities
  tourChatId: string | null
}) {
  const roster = useMemo(() => snapshot ? buildGroupRosterCandidates(snapshot, identitiesById) : [], [snapshot, identitiesById])
  const topicId = activeChat?.kind === 'topic' ? activeChat.id : null
  const sourceId = topicId ? activeChat?.source_chat_id ?? '' : ''
  const rosterIds = useRosters(topicId ? [sourceId, topicId].filter(Boolean) : [])
  const tourRoster = useRosters(tourChatId ? [tourChatId] : [])
  const composerGroupMembers = useMemo(() => !topicId ? roster
    : topicMentionCandidates(roster, rosterIds[sourceId], rosterIds[topicId], identitiesById), [roster, topicId, sourceId, rosterIds, identitiesById])
  return { composerGroupMembers, tourMembers: tourChatId ? tourRoster[tourChatId] : null }
}
