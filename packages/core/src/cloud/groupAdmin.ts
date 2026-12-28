/** Shared human/agent group transport. Authorization belongs to the database. */
export interface GroupAdminRpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{
    data: unknown
    error: { message: string; code?: string } | null
  }>
}

/** Group administration also reaches the same account on another schema, as SupabaseClient does. */
export interface GroupAdminClient extends GroupAdminRpcClient {
  schema(name: 'identity'): GroupAdminRpcClient
}

interface GroupInfo extends Record<string, unknown> {
  id: string
  my_role: 'owner' | 'admin' | 'member' | null
  can_manage: boolean
  can_dissolve: boolean
  can_archive_topic: boolean
}

export type GroupMemberRole = 'admin' | 'member'
type GroupJoinStatus = 'joined' | 'pending_approval' | 'already_member'
interface GroupJoinReceipt extends Record<string, unknown> {
  chat_id: string
  status: GroupJoinStatus
}
export interface GroupInvitationReceipt extends Record<string, unknown> {
  chat_id: string
  status: GroupJoinStatus | 'pending' | 'accepted' | 'rejected'
}

/**
 * What the sandbox rule says of an addition before it is made (chat.check_invite_policy_as). `confirm`: the person is asked
 * first, told their own agents that are not sandboxed and only whether other people's are there too.
 */
export type InvitePolicyAnswer =
  | { answer: 'allow' }
  | { answer: 'confirm'; ownAgents: { id: string; name: string }[]; othersAgents: boolean }
/** Stands in for an agent about to be created, which has no id yet. */
export const NEW_AGENT = 'agent'

function record(value: unknown, operation: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${operation}: database returned no authoritative result`)
  }
  return value as Record<string, unknown>
}

/** An RPC's data, or its error with the SQLSTATE: a caller can tell a transient rollback (40P01) from a refusal. */
export async function rpcData(response: ReturnType<GroupAdminRpcClient['rpc']>): Promise<unknown> {
  const { data, error } = await response
  if (error) throw Object.assign(new Error(error.message), error.code ? { code: error.code } : {})
  return data
}

// PostgREST's code for a function the server does not have, or has only under other argument names.
const noSuchFunction = (error: unknown) => (error as { code?: unknown } | null)?.code === 'PGRST202'

/**
 * @@@server-without-sandbox-rule - A backend older than 0.3.33 has none of the sandbox rule's functions: there is no rule
 * on it, and everything goes as it did before the rule, by `before`. A failed call alone does not show that, since a
 * misspelt argument answers the same PGRST202; only the rule's function that takes no arguments can. Every other error,
 * and PGRST202 from a server that has the rule, is thrown as it came.
 */
export async function orWithoutSandboxRule<T>(identity: () => GroupAdminRpcClient, ruled: () => Promise<T>, before: () => Promise<T>): Promise<T> {
  try {
    return await ruled()
  } catch (error) {
    if (!noSuchFunction(error)) throw error
    const probe = await identity().rpc('sandbox_rule_required', {})
      .then(({ error: missing }) => missing, (failure: unknown) => failure)
    if (!noSuchFunction(probe)) throw error
    return before()
  }
}

/** actor is supplied by the authenticated app or trusted MCP session, never a model argument. */
export function createGroupAdmin(client: GroupAdminClient, actor: string) {
  if (!actor.trim()) throw new Error('A group operation requires an explicit actor')

  async function object(name: string, response: ReturnType<GroupAdminRpcClient['rpc']>, expected: Record<string, unknown> = {}) {
    const row = record(await rpcData(response), name)
    for (const [key, value] of Object.entries(expected)) {
      if (row[key] !== value) throw new Error(`${name}: database did not confirm ${key}`)
    }
    return row
  }
  async function list(name: string, response: ReturnType<GroupAdminRpcClient['rpc']>) {
    const rows = await rpcData(response)
    if (!Array.isArray(rows)) throw new Error(`${name}: database returned no list`)
    return rows.map((row) => record(row, name))
  }
  function infoResult(row: Record<string, unknown>): GroupInfo {
    if (typeof row.can_manage !== 'boolean' || typeof row.can_dissolve !== 'boolean' || typeof row.can_archive_topic !== 'boolean') {
      throw new Error('group_info_as: database returned no capabilities')
    }
    if (row.my_role !== null && !['owner', 'admin', 'member'].includes(String(row.my_role))) {
      throw new Error('group_info_as: database returned no actor role')
    }
    return row as GroupInfo
  }
  function confirmStatus(row: Record<string, unknown>, statuses: readonly string[], message: string) {
    if (!statuses.includes(String(row.status))) throw new Error(message)
    return row
  }

  return {
    async info(chatId: string): Promise<GroupInfo> {
      return infoResult(await object('group_info_as', client.rpc('group_info_as', { p_chat_id: chatId, p_as_user_id: actor }), { id: chatId }))
    },
    async remove(chatId: string, member: string) {
      const row = await object('remove_group_member_as', client.rpc('remove_group_member_as', { p_chat_id: chatId, p_member_user_id: member, p_as_user_id: actor }), { chat_id: chatId, user_id: member })
      return confirmStatus(row, ['removed', 'already_absent'], 'remove_group_member_as: removal was not confirmed')
    },
    async setRole(chatId: string, member: string, role: GroupMemberRole) {
      return object('set_group_member_role_as', client.rpc('set_group_member_role_as', { p_chat_id: chatId, p_member_user_id: member, p_role: role, p_as_user_id: actor }), { chat_id: chatId, user_id: member, role })
    },
    /** Only the current owner, acting as themself, hands the group to a live human member; they become an admin. */
    async transferOwner(chatId: string, newOwner: string) {
      return object('transfer_group_owner_as', client.rpc('transfer_group_owner_as', { p_chat_id: chatId, p_new_owner_user_id: newOwner, p_as_user_id: actor }), { chat_id: chatId, owner_user_id: newOwner })
    },
    async setListenMode(chatId: string, agent: string, mode: 'active' | 'passive') {
      return object('set_agent_listen_mode_as', client.rpc('set_agent_listen_mode_as', { p_chat_id: chatId, p_agent_user_id: agent, p_mode: mode, p_as_user_id: actor }), { chat_id: chatId, user_id: agent, listen_mode: mode })
    },
    async update(chatId: string, changes: Record<string, unknown>): Promise<GroupInfo> {
      return infoResult(await object('update_group_as', client.rpc('update_group_as', { p_chat_id: chatId, p_changes: changes, p_as_user_id: actor }), { id: chatId }))
    },
    async archive(chatId: string) {
      return object('archive_group_as', client.rpc('archive_group_as', { p_chat_id: chatId, p_as_user_id: actor }), { chat_id: chatId, status: 'archived' })
    },
    async restore(chatId: string) {
      return object('restore_group_as', client.rpc('restore_group_as', { p_chat_id: chatId, p_as_user_id: actor }), { chat_id: chatId, status: 'active' })
    },
    async joinRequests(chatId: string, includeDecided = true) {
      return list('list_group_join_requests', client.rpc('list_group_join_requests', { p_chat_id: chatId, p_include_decided: includeDecided, p_as_user_id: actor }))
    },
    /** Join requests of every group the actor manages, in one read (same rows and authority as `joinRequests`). */
    async managedJoinRequests(includeDecided = true) {
      return list('list_managed_group_join_requests', client.rpc('list_managed_group_join_requests', { p_include_decided: includeDecided, p_as_user_id: actor }))
    },
    async decideJoin(requestId: string, accept: boolean) {
      return object('decide_group_join', client.rpc('decide_group_join', { p_request_id: requestId, p_accept: accept, p_as_user_id: actor }), { request_id: requestId, status: accept ? 'accepted' : 'rejected' })
    },
    /** `asTask`:任务座位 —— 不发「加入了群聊」(gugu-dev#181)。 */
    async addAgent(chatId: string, agent: string, { asTask = false }: { asTask?: boolean } = {}): Promise<GroupJoinReceipt> {
      const row = await object('add_group_agent', client.rpc('add_group_agent', { p_chat_id: chatId, p_agent_user_id: agent, p_message: null, p_as_user_id: actor, p_as_task: asTask }), { chat_id: chatId })
      return confirmStatus(row, ['joined', 'pending_approval', 'already_member'], 'add_group_agent: unexpected membership result') as GroupJoinReceipt
    },
    /** `chatId` null: a group about to be created. The addition is judged again; asking first puts one question to the person for everybody picked. */
    async checkInvitePolicy(chatId: string | null, invitees: readonly string[]): Promise<InvitePolicyAnswer> {
      const answered = await orWithoutSandboxRule(() => client.schema('identity'),
        () => rpcData(client.rpc('check_invite_policy_as', { p_chat_id: chatId, p_invitees: invitees, p_as_user_id: actor })),
        async () => ({ answer: 'allow' }))
      const row = record(answered, 'check_invite_policy_as')
      if (row.answer === 'allow') return { answer: 'allow' }
      if (row.answer !== 'confirm' || !Array.isArray(row.own_agents) || typeof row.others_agents !== 'boolean') throw new Error(`check_invite_policy_as: the database did not allow this (${String(row.answer)})`)
      return { answer: 'confirm', othersAgents: row.others_agents, ownAgents: row.own_agents.map((agent) => {
        const { id, display_name } = record(agent, 'check_invite_policy_as')
        return { id: String(id), name: String(display_name) }
      }) }
    },
    /** `confirmed`: the person was asked about the sandbox rule and agreed. */
    async invite(chatId: string, target: string, text: string, confirmed = false): Promise<GroupInvitationReceipt> {
      const row = await orWithoutSandboxRule(() => client.schema('identity'),
        () => object('request_group_invitation_as_v2', client.rpc('request_group_invitation_as_v2', { p_chat_id: chatId, p_invitee_user_id: target, p_message: text, p_as_user_id: actor, p_confirmed: confirmed }), { chat_id: chatId }),
        () => object('request_group_invitation_as', client.rpc('request_group_invitation_as', { p_chat_id: chatId, p_invitee_user_id: target, p_message: text, p_as_user_id: actor }), { chat_id: chatId }))
      return confirmStatus(row, ['joined', 'pending', 'already_member', 'pending_approval'], 'request_group_invitation: invitation was not confirmed') as GroupInvitationReceipt
    },
    async invitations(sent: boolean, includeDecided = true) {
      return list('list_group_invitations_as', client.rpc('list_group_invitations_as', { p_sent: sent, p_include_decided: includeDecided, p_as_user_id: actor }))
    },
    async decideInvitation(invitationId: string, accept: boolean) {
      const row = await object('decide_group_invitation_as', client.rpc('decide_group_invitation_as', { p_invitation_id: invitationId, p_accept: accept, p_as_user_id: actor }), { invitation_id: invitationId })
      return confirmStatus(row, accept ? ['accepted', 'pending_approval'] : ['rejected'], 'decide_group_invitation_as: invitation decision was not confirmed')
    },
    async postAnnouncement(chatId: string, text: string) {
      const row = await object('post_group_announcement_as', client.rpc('post_group_announcement_as', { p_chat_id: chatId, p_text: text, p_as_user_id: actor }), { chat_id: chatId })
      if (typeof row.id !== 'string' || !row.id) throw new Error('post_group_announcement_as: announcement was not confirmed')
      return row
    },
    async updateAnnouncement(id: string, changes: { content?: string; pinned?: boolean }) {
      return object('update_group_announcement_as', client.rpc('update_group_announcement_as', { p_announcement_id: id, p_changes: changes, p_as_user_id: actor }), { id })
    },
    async deleteAnnouncement(id: string) {
      return object('delete_group_announcement_as', client.rpc('delete_group_announcement_as', { p_announcement_id: id, p_as_user_id: actor }), { id, status: 'deleted' })
    },
    async undoFlood(id: string) {
      const rows = await list('undo_agent_flood_adjustment', client.rpc('undo_agent_flood_adjustment', { p_adjustment_id: id, p_as_user_id: actor }))
      const row = rows[0]
      if (rows.length !== 1 || row?.adjustment_id !== id || typeof row.restored !== 'number') throw new Error('undo_agent_flood_adjustment: restoration was not confirmed')
      return row
    },
  }
}

/** Both transports upload the same validated asset and save all storage references together. */
export async function setGroupAvatar(
  admin: ReturnType<typeof createGroupAdmin>,
  chatId: string,
  uploaderUserId: string,
  file: File,
  upload: (path: string, file: File) => Promise<string>,
): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Group avatar must be an image')
  if (file.size > 5 * 1024 * 1024) throw new Error('Group avatar must not exceed 5 MB')
  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'image'
  const path = `${uploaderUserId}/group-avatar/${crypto.randomUUID()}-${safeName}`
  const url = await upload(path, file)
  const row = await admin.update(chatId, {
    avatar_url: url, avatar_storage_bucket_id: 'chat-media', avatar_storage_object_name: path,
  })
  if (row.avatar_url !== url) throw new Error('update_group_as: avatar was not confirmed')
  return url
}

/** Back to the default face: the picture's URL and both storage references are cleared together. */
export async function clearGroupAvatar(admin: ReturnType<typeof createGroupAdmin>, chatId: string): Promise<void> {
  const row = await admin.update(chatId, { avatar_url: null, avatar_storage_bucket_id: null, avatar_storage_object_name: null })
  if (row.avatar_url) throw new Error('update_group_as: avatar was not cleared')
}
