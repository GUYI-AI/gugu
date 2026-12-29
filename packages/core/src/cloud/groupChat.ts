import { createGroupAdmin, type GroupAdminRpcClient, type GroupInvitationReceipt } from './groupAdmin'

/** The ordinary group-creation path shared by the app, host and agent MCP. */
type GroupChatRpcClient = GroupAdminRpcClient

export async function createGroupChat(
  client: GroupChatRpcClient,
  name: string,
  creatorId: string,
  memberIds: string[],
  groupPrompt?: string | null,
  creatingAgentId?: string,
  /** The id the group will have; a caller that drew the group's face before creating it passes the id it drew. */
  chatId: string = crypto.randomUUID(),
): Promise<string> {
  const normalizedName = name.trim()
  if (!normalizedName) throw new Error('Group name is required')
  const selectedMemberIds = [...new Set(memberIds)].filter((id) => id && id !== creatorId)
  if (creatingAgentId && !selectedMemberIds.includes(creatingAgentId)) throw new Error('Creating Agent must be an initial member')

  const { data, error } = await client.rpc('create_gugu_group', {
    p_chat_id: chatId,
    p_name: normalizedName,
    p_owner_user_id: creatorId,
    p_initial_members: selectedMemberIds.map((id) => ({ user_id: id, role: id === creatingAgentId ? 'admin' : 'member' })),
    p_default_agent_type: null,
    p_group_prompt: groupPrompt?.trim() || null,
  })
  if (error) throw new Error(error.message)
  const row: { readonly id?: unknown } | null | undefined = Array.isArray(data) ? data[0] : data
  if (row && typeof row.id === 'string' && row.id.length > 0) return row.id
  throw new Error('create_gugu_group: database did not confirm the created group')
}

interface GroupCreationIdentity { id: string; type: string; owner_user_id: string | null }
interface GroupCreationResult {
  chat_id: string
  name: string
  member_user_ids: string[]
  invitations: GroupInvitationReceipt[]
  invitation_errors: Array<{ invitee_user_id: string; error: string }>
}

// The note sent with an invitation the inviter wrote nothing for (the server requires one). It is for agents and older
// clients: the invitation card says the same in the reader's language and hides this note (isGroupInvitationNote).
export const groupInvitationNote = (groupName: string) => `邀请你加入群聊「${groupName}」。`
export const isGroupInvitationNote = (note: string) => /^邀请你加入群聊「.*」。$/s.test(note)

/** Related agents enter initially; every external identity uses the common invitation door. */
export async function createGroupWithInvitations(
  client: GroupChatRpcClient,
  name: string,
  owner: string,
  actor: string,
  identities: readonly GroupCreationIdentity[],
  groupPrompt?: string | null,
  newChatId?: string,
  /** The person was asked about the sandbox rule for everyone selected, and agreed. */
  confirmed = false,
): Promise<GroupCreationResult> {
  const selected = [...new Map(identities.filter((row) => row.id !== owner).map((row) => [row.id, row])).values()]
  if (selected.some((row) => !['human', 'agent'].includes(row.type))) throw new Error('Selected group identity does not exist')
  const direct = selected.filter((row) => row.type === 'agent' && row.owner_user_id === owner).map((row) => row.id)
  // The creating Agent has management authority; its human stays the sole owner.
  const chatId = await createGroupChat(client, name, owner, direct, groupPrompt, actor === owner ? undefined : actor, newChatId)
  const admin = createGroupAdmin(client, actor)
  const result: GroupCreationResult = { chat_id: chatId, name: name.trim(), member_user_ids: [owner, ...direct], invitations: [], invitation_errors: [] }
  const external = selected.filter((row) => !direct.includes(row.id))
  // The owner's dialog uses the same picker as AddGroupMembers. Keep the agent
  // tool's unbounded input serial, and collect each batch in selection order.
  const batches = actor === owner ? [external] : external.map(target => [target])
  for (const batch of batches) {
    const outcomes = await Promise.allSettled(batch.map(target => admin.invite(chatId, target.id, groupInvitationNote(result.name), confirmed)))
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') result.invitations.push(outcome.value)
      // Creation already committed. Keep the chat ID and each failure rather than retrying creation.
      else result.invitation_errors.push({ invitee_user_id: batch[index]!.id, error: String((outcome.reason as Error).message) })
    })
  }
  return result
}
