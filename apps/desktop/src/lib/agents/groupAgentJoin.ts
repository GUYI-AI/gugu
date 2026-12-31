/**
 * 把 agent 拉进群的拒绝原因(库里 chat.add_group_agent / decide_group_join 的稳定 ASCII 标识)与待审请求。
 * ❌ 不把数据库原文贴给用户。
 */

/** 库里抛的拒绝标识 → messaging 命名空间里的文案 key。认不出的返回 null(交给通用失败文案)。 */
const DENIAL_KEYS: Record<string, string> = {
  member_limit_reached: 'group.join.denied.memberLimit',
  // 链接入群、审批、加好友入群这几条路抛的是这句英文,与 member_limit_reached 同一件事:群满了。
  'Group member limit reached': 'group.join.denied.memberLimit',
  cloud_agent: 'chatService.errors.cloudAgentGroupUnsupported',
  agent_not_owned: 'group.join.denied.agentNotOwned',
  actor_not_member: 'group.join.denied.notMember',
  // The group changed between the question and the addition (@@@invite-confirm).
  invite_confirmation_required: 'group.join.denied.confirmationRequired',
  group_link_internal: 'group.join.denied.organizationOnly',
  managed_external_approval_required: 'group.join.denied.agentNotOutside',
  managed_group_forbidden: 'group.join.denied.agentForbidden',
  group_archived: 'group.join.denied.groupArchived',
  not_a_group: 'group.join.denied.groupArchived',
  join_request_requester_left: 'group.join.denied.requesterLeft',
  join_request_agent_owner_left: 'group.join.denied.agentOwnerLeft',
  'Join request already decided': 'group.join.denied.alreadyDecided',
}

export function groupJoinDenialKey(message: string | null | undefined): string | null {
  if (!message) return null
  for (const [code, key] of Object.entries(DENIAL_KEYS)) {
    if (message.includes(code)) return key
  }
  return null
}

export type AgentJoinRequestStatus = 'pending' | 'accepted' | 'rejected'

/** 发起人自己那头每个 agent 最近一条请求的状态(RPC 已按 updated_at 倒序)。 */
export function latestAgentJoinRequestStatus(
  rows: ReadonlyArray<{ agent_user_id: string; status: string }>,
): Map<string, AgentJoinRequestStatus> {
  const latest = new Map<string, AgentJoinRequestStatus>()
  for (const row of rows) {
    if (latest.has(row.agent_user_id)) continue
    if (row.status === 'pending' || row.status === 'accepted' || row.status === 'rejected') latest.set(row.agent_user_id, row.status)
  }
  return latest
}

/** 待审请求要显示的身份:申请人(人或 agent),以及 agent 请求里替它发起的人。 */
export function joinRequestIdentityIds(rows: ReadonlyArray<{ requester_user_id: string; requested_by_user_id?: string | null }>): string[] {
  return [...new Set(rows.flatMap((row) => (row.requested_by_user_id ? [row.requester_user_id, row.requested_by_user_id] : [row.requester_user_id])))]
}
