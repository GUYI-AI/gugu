import type { GroupAgentItem, GroupCollabSnapshot, GroupMemberItem } from '@gugu/core/shared/types/chat'
import { normalizeGroupRole } from '@gugu/core/shared/enums/groupRoleModels'
import { resolveListenModeDefault } from '@gugu/core/cloud/listenMode'
import type { RosterSeat } from './sync/listAnswers'

/**
 * 名册读到 0 行。@@@5856 这**不是**加载故障:来源会话成员读得到话题参与者,0 行只在话题里已经没有在册的
 * 参与者,或读的人不在来源会话时出现。调用方如实说「暂时看不到成员」,❌ 不是「关掉再打开一次」。
 */
export class GroupCollabEmptyError extends Error { constructor() { super('Group collab roster is empty for this viewer') } }

/**
 * @@@roster-snapshot — what a room surface draws: the seats of its roster cell (@@@roster-cell: who sits, role, type,
 * listen mode). They are the cell's or, for the first frame, the stored copy of it; no other source names a member.
 */
export function rosterSnapshot(seats: readonly RosterSeat[]): GroupCollabSnapshot {
  const humans: GroupMemberItem[] = []
  const agents: GroupAgentItem[] = []
  for (const seat of seats) {
    const role = normalizeGroupRole(seat.role ?? 'member')
    if (seat.type !== 'agent') { humans.push({ id: seat.user_id, role, type: 'human', account_status: null }); continue }
    // A stored copy may still hold a value written before 'adaptive' was retired: the same rule as every reader.
    agents.push({ id: seat.user_id, role, type: 'agent', account_status: 'active', listen_mode: resolveListenModeDefault(seat.listen_mode) })
  }
  return { humans, agents }
}
