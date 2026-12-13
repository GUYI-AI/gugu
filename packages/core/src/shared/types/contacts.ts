import type { AgentDesiredStatus, AgentType, ChatStatus, GroupJoinMode, GroupMemberRole } from './chat'

export type FriendRequestStatus = 'pending' | 'accepted' | 'rejected'

export interface ContactUser {
  id: string
  gugu_number?: number | null
  display_name: string
  avatar: string | null
  // @@@no-peer-email (#635) - email is never fetched for peers (PII; see contacts CONTACT_USER_SELECT).
  // Absent on every contact model; own email comes from the auth session, not this type.
  email?: string | null
  type?: 'human' | 'agent'
  alias?: string | null
  owner_user_id?: string | null
  removed_at?: string | null
  created_at?: string | null
  // An agent's engine is not a contact field: it is presence's `agentType` (@@@agent-engine), read where it is shown.
  project_path?: string | null
}

/**
 * @@@contact-profile — the profile cell (@@@profile-cell) of a contact. It is held apart from the identity and may not
 * have been read yet, so these are not fields of `ContactUser`: not read is not "none", "private" or "online". A surface
 * asks `hasProfile` first and leaves the item out until it is; whatever writes a profile back takes a `ContactWithProfile`.
 */
interface ContactProfile {
  bio: string | null
  agent_public: boolean | null
  desired_status: AgentDesiredStatus | null
  // @@@1761 'cloud:' 前缀 = 云 agent 运行时标记（isCloudAgentMarked 判定用）
  device_id: string | null
}
export type ContactWithProfile = ContactUser & ContactProfile

/** The projection lays the whole profile cell on a contact or none of it, so one of its fields tells. */
export function hasProfile(contact: ContactUser): contact is ContactWithProfile {
  return 'agent_public' in contact
}

export interface FriendRequest {
  id: string
  sender_id: string
  receiver_id: string
  sender?: ContactUser
  receiver?: ContactUser
  message: string | null
  status: FriendRequestStatus
  created_at: string
}

export interface AcceptFriendRequestResult {
  chatId: string | null
  name: string | null
  kind: 'group' | null
  created: boolean
}

/** One of my contact labels: the value the account log carries for it (friendship_changed, change 'contact_group'). */
export interface ContactGroup {
  id: string
  name: string
  sort_order: number
  contactIds: string[]
}

export interface ContactGroupChat {
  id: string
  public_id?: number | null
  kind: 'group'
  name: string
  alias?: string | null
  avatar_url: string | null
  status?: ChatStatus
  group_prompt?: string | null
  default_agent_type?: AgentType | null
  is_muted: boolean
  // @@@1694 当前用户在该群的角色（owner/admin/member）——通讯录群行右键菜单角色化「退出群聊/解散群聊」用。
  // 来自会话投影的 chat_members.role；未取到为 null。
  my_role?: GroupMemberRole | null
}

export interface PublicGroupInviteGroup {
  id: string
  public_id: number
  kind: 'group'
  name: string
  member_count: number
  is_member: boolean
  is_muted: boolean | null
  // @@@group-join-mode (#1018 step3 #858) — open(直接加入) / approval(需审批) / invite_only(仅邀请)。
  join_mode: GroupJoinMode
  // 本人对该群的待决请求状态（null=无请求；pending=已申请待审批；rejected=被拒）。
  join_request_status: 'pending' | 'accepted' | 'rejected' | null
}

export interface PublicGroupInviteLookupResult {
  status: 'joined' | 'available' | 'not_found'
  group: PublicGroupInviteGroup | null
}

// @@@direct-join (#653) - open 群扫码直接入群；#858 起 approval 群扫码改为提交加入请求。
export interface PublicGroupJoinResult {
  status: 'joined' | 'pending'
  group: PublicGroupInviteGroup
}

// @@@1175 — Explore 公开群发现结果行（search_discoverable_groups RPC）。仅命中 is_discoverable=true 的群。
// join_token 随结果返回（对 opt-in 公开群不再是防枚举秘密），前端凭它走现成 requestGroupJoin（open→入群 / approval→申请）。
export interface DiscoverableGroup {
  id: string
  public_id: number
  name: string
  description: string | null
  avatar_url: string | null
  member_count: number
  is_member: boolean
  join_mode: GroupJoinMode
  join_request_status: 'pending' | 'accepted' | 'rejected' | null
  join_token: string | null
  // @@@1874 — 群「邀请链接」开关。false = 链接关，凭 token 的入群会被 RPC 以「邀请链接已关闭」拒；
  // 前端据此把该群「加入」置灰 + 给行级说明，不呈现注定失败的可点按钮。
  invite_link_enabled: boolean
  creator_name: string | null
}
