import type { GroupAgentItem, GroupCollabSnapshot, GroupMemberItem, GroupSchedulerState, GroupTaskItem } from '@gugu/core/shared/types/chat'
import { normalizeGroupRole } from '@gugu/core/shared/enums/groupRoleModels'
import { resolveListenModeDefault } from '@gugu/core/cloud/listenMode'
import type { RosterSeat } from './messages/chatProjectionAlgebra'

/** One agent's work state in a room (chat.group_agent_states). */
export type GroupAgentStateRow = {
  agent_user_id: string
  client: string | null
  runtime: string | null
  model_source: string | null
  tools: string[] | null
  permission_scope: string | null
  current_task_id: string | null
  last_action: string | null
  last_active_at: string | null
}

/** A room's work board (getGroupCollab): its scheduler, its tasks and its agents' work states — never who sits in it. */
export type GroupWorkBoard = { scheduler: GroupSchedulerState | null; tasks: GroupTaskItem[]; agentStates: GroupAgentStateRow[] }

/**
 * @@@roster-snapshot — what a room surface draws: the seats of its roster cell (@@@roster-cell: who sits, role, type,
 * listen mode) with its work board laid over the agents. The seats are the cell's or, for the first frame, the stored
 * copy of it; no other source names a member. `board` null: not read yet (an empty scheduler, no work).
 */
export function rosterSnapshot(chatId: string, seats: readonly RosterSeat[], board: GroupWorkBoard | null): GroupCollabSnapshot {
  const tasks = board?.tasks ?? []
  const stateByAgent = new Map((board?.agentStates ?? []).map(state => [state.agent_user_id, state]))
  const titleByTask = new Map(tasks.map(task => [task.id, task.title]))
  const humans: GroupMemberItem[] = []
  const agents: GroupAgentItem[] = []
  for (const seat of seats) {
    const role = normalizeGroupRole(seat.role ?? 'member')
    if (seat.type !== 'agent') { humans.push({ id: seat.user_id, role, type: 'human', account_status: null }); continue }
    const state = stateByAgent.get(seat.user_id)
    agents.push({
      id: seat.user_id, role, type: 'agent', account_status: 'active',
      client: state?.client ?? null,
      model_source: state?.model_source ?? null,
      tools: state?.tools ?? [],
      permission_scope: state?.permission_scope ?? null,
      current_task_id: state?.current_task_id ?? null,
      current_task_title: state?.current_task_id ? (titleByTask.get(state.current_task_id) ?? null) : null,
      last_action: state?.last_action ?? null,
      last_active_at: state?.last_active_at ?? null,
      // A stored copy may still hold a value written before 'adaptive' was retired: the same rule as every reader.
      listen_mode: resolveListenModeDefault(seat.listen_mode),
    })
  }
  return { scheduler: scheduler(chatId, board), humans, agents, sessions: tasks }
}

function scheduler(chatId: string, board: GroupWorkBoard | null): GroupSchedulerState {
  const tasks = board?.tasks ?? []
  const queue = tasks.filter(task => task.status !== 'done' && task.status !== 'cancelled').length
  const blocked = tasks.filter(task => task.status === 'review').length
  const row = board?.scheduler
  if (row) return { ...row, queue_count: row.queue_count ?? queue, blocked_count: row.blocked_count ?? blocked }
  return { chat_id: chatId, paused: false, queue_count: queue, blocked_count: blocked, summary: null,
    updated_at: board ? new Date().toISOString() : new Date(0).toISOString() }
}
