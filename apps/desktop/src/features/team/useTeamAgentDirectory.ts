import { useCallback, useMemo } from 'react'
import { useRoomAuthorityRevision } from '../../hooks/useRoomAuthorityRevision'
import { readSignal, refreshFailure, replica, useReplica } from '../../lib/replica'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useTeamSession } from './context'
import { teamMapSelectionVisible, TeamActivityMembershipLost, projectTeamAgentDirectory, projectTeamGroupActivity, type TeamActivityEvent, type TeamAgentDirectory } from './teamAgentDirectory'
import { readTeamGroupActivity } from './teamGroupActivityRead'
import type { TeamDirectoryMember } from './types'

const emptyDirectory: TeamAgentDirectory = { members: [], groups: [] }
const noEvents: TeamActivityEvent[] = []
const teamGroupActivity = replica({
  name: 'teamGroupActivity',
  scope: 'account',
  // Room activity/roster changes already have a coalesced push subscription. Reopening a group rechecks permission.
  keep: 0, refreshOnFocus: true,
  read: (viewerId, _teamId: string, _memberRevision: number, groupId: string, agentId: string | null) =>
    readTeamGroupActivity(viewerId, groupId, readSignal(), agentId),
})

/** The verified team session still has to match the currently active renderer account. */
function activeTeamContext(session: ReturnType<typeof useTeamSession>, viewerId: string) {
  return session.status === 'ready' && session.context?.member_identity_id === viewerId
    && session.context.member_state === 'active' ? session.context : null
}

export function useTeamAgentDirectory(members: readonly TeamDirectoryMember[], selectedGroupId: string | null, agentId: string | null = null) {
  const { user } = useAuth()
  const session = useTeamSession()
  const { chats, identitiesById, chatsRead, chatsLoadFailed, refreshChats, subscribeAccountRevision } =
    useChatStore('chats', 'identitiesById', 'chatsRead', 'chatsLoadFailed', 'refreshChats', 'subscribeAccountRevision')
  const viewerId = user?.id ?? ''
  const context = activeTeamContext(session, viewerId)
  const directoryState = session.status === 'error' || chatsLoadFailed ? 'error' : context && chatsRead ? 'ready' : 'loading'
  const directory = useMemo(() => directoryState === 'ready'
    ? projectTeamAgentDirectory(viewerId, members, chats, identitiesById) : emptyDirectory,
  [viewerId, directoryState, members, chats, identitiesById])
  const groupId = selectedGroupId && teamMapSelectionVisible(directory, selectedGroupId, agentId) ? selectedGroupId : null
  const teamId = context?.team_id
  const revision = context?.membership_revision
  const reading = useReplica(teamGroupActivity, groupId && teamId && revision !== undefined ? [teamId, revision, groupId, agentId] : null)
  const reload = useCallback(async () => {
    if (groupId && teamId && revision !== undefined) await teamGroupActivity.refresh(teamId, revision, groupId, agentId)
  }, [groupId, teamId, revision, agentId])
  useRoomAuthorityRevision({ chatId: groupId, sourceChatId: null, isRoom: !!groupId, userId: viewerId || null,
    loadGroupCollab: reload, subscribeAccountRevision })
  const failure = refreshFailure(reading)
  const value = reading.state === 'value' && !reading.previous && !failure ? reading.value : null
  const events = useMemo(() => value && groupId ? projectTeamGroupActivity(viewerId, groupId, directory, value, agentId) : noEvents,
    [viewerId, groupId, directory, value, agentId])
  const state = !groupId ? 'unselected' : failure ? 'error' : value ? 'ready' : 'loading'
  return { directory, directoryState, retryDirectory: () => { if (session.status === 'error') session.retry(); else void refreshChats() },
    activity: { events, state, retry: reload, membershipLost: !!groupId && failure instanceof TeamActivityMembershipLost } } as const
}
