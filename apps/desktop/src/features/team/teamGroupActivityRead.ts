import { dataClient, getCurrentAuthUserId } from '../../lib/supabase'
import { TEAM_ACTIVITY_WINDOW, TeamActivityMembershipLost, type TeamActivitySource } from './teamAgentDirectory'

/**
 * Opt-in read under the viewer's existing chat RLS, not a team-admin/service-role read. Unlike getGroupCollab,
 * it never asks for transcripts, task titles, summaries, tool metadata, settings, or the full task/roster history.
 */
export async function readTeamGroupActivity(viewerId: string, groupId: string, signal: AbortSignal, agentId: string | null = null): Promise<TeamActivitySource> {
  const assertAccount = async () => {
    if (await getCurrentAuthUserId() !== viewerId) throw new Error('Team activity account changed')
  }
  await assertAccount()
  const db = dataClient.schema('chat')
  const signalRead = db.from('group_agent_states').select('chat_id,agent_user_id,last_active_at')
    .eq('chat_id', groupId).not('last_active_at', 'is', null)
  const taskRead = db.from('group_tasks').select('chat_id,id,owner_agent_user_id,status,updated_at')
    .eq('chat_id', groupId).not('owner_agent_user_id', 'is', null)
  // A person -> Agent drill-down is a scoped read, not a filter after a busy group's first 24 rows.
  const [activity, tasks] = await Promise.all([
    (agentId ? signalRead.eq('agent_user_id', agentId) : signalRead)
      .order('last_active_at', { ascending: false }).order('agent_user_id').limit(TEAM_ACTIVITY_WINDOW).abortSignal(signal),
    (agentId ? taskRead.eq('owner_agent_user_id', agentId) : taskRead)
      .order('updated_at', { ascending: false }).order('id').limit(TEAM_ACTIVITY_WINDOW).abortSignal(signal),
  ])
  if (activity.error) throw new Error(activity.error.message)
  if (tasks.error) throw new Error(tasks.error.message)
  if (!Array.isArray(activity.data) || !Array.isArray(tasks.data)) throw new Error('Team activity rows unavailable')
  const signals = activity.data, rows = tasks.data
  // Recheck at the end. Even if a recently removed agent still has a task, it is not a current roster member.
  const ids = new Set(agentId ? [viewerId, agentId] : [viewerId])
  for (const row of signals) ids.add(row.agent_user_id)
  for (const row of rows) if (row.owner_agent_user_id) ids.add(row.owner_agent_user_id)
  const roster = await db.from('active_members').select('user_id').eq('chat_id', groupId)
    .in('user_id', [...ids]).limit(ids.size).abortSignal(signal)
  if (roster.error) throw new Error(roster.error.message)
  await assertAccount()
  if (!Array.isArray(roster.data)) throw new Error('Team activity roster unavailable')
  const memberIds = roster.data.map((row: { user_id: string }) => row.user_id)
  if (!memberIds.includes(viewerId) || (agentId && !memberIds.includes(agentId))) throw new TeamActivityMembershipLost()
  return { groupId, memberIds, signals, tasks: rows }
}
