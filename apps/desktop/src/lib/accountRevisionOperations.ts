import type { ContactGroup } from '@gugu/core/shared/types/contacts'
// The shape of one account revision operation and the pure readers of its payload, shared by the revision runtime's
// message writes and the coordinator. No runtime imports: it sits below both.
export type AccountRevisionOperation = {
  revision: string
  event: string
  payload: unknown
}

export const ACCOUNT_REVISION_EVENTS = [
  'agent_changed',
  'chat_changed',
  'chat_members_changed',
  'chat_meta_changed',
  'device_changed',
  'friend_requests_changed',
  'friendship_changed',
  'group_collab_changed',
  'group_invitations_changed',
  'gugu_decision_event',
  'message_file_changed',
  'presence_changed',
  'workspace_changed',
] as const

export type AccountRevisionEvent = typeof ACCOUNT_REVISION_EVENTS[number]

/**
 * An alias edit (friendship_changed for a contact, chat_meta_changed for a group) says so and carries the new alias
 * (null: removed): the event writes the alias, it is not a hint to read it. Null: not an alias edit.
 */
export function readAliasChange(payload: unknown): { alias: string | null } | null {
  const raw = payload as { change?: unknown; alias?: unknown } | null
  if (raw?.change !== 'alias') return null
  if (raw.alias !== null && typeof raw.alias !== 'string') throw new Error('an alias change requires its alias')
  return { alias: raw.alias }
}

/**
 * A change to one of my contact groups (friendship_changed, change 'contact_group') carries the group as the change left
 * it; null (with a tombstone): the group is gone. The event writes the cell, it is not a hint to read. Null: not this kind.
 */
export function readContactGroupChange(payload: unknown): { groupId: string; group: ContactGroup | null } | null {
  const raw = payload as { change?: unknown; group_id?: unknown; group?: unknown; tombstone?: unknown } | null
  if (raw?.change !== 'contact_group') return null
  if (typeof raw.group_id !== 'string' || !raw.group_id) throw new Error('a contact group change requires its group_id')
  if (raw.group === null) {
    if (raw.tombstone !== true) throw new Error('a contact group without a value must be a tombstone')
    return { groupId: raw.group_id, group: null }
  }
  const group = raw.group as { id?: unknown; name?: unknown; sort_order?: unknown; member_ids?: unknown } | undefined
  if (!group || group.id !== raw.group_id || typeof group.name !== 'string' || typeof group.sort_order !== 'number'
    || !Array.isArray(group.member_ids) || !group.member_ids.every((id) => typeof id === 'string')) {
    throw new Error('a contact group change carries a malformed group')
  }
  return { groupId: raw.group_id, group: { id: raw.group_id, name: group.name, sort_order: group.sort_order, contactIds: group.member_ids as string[] } }
}

/**
 * An identity's removal reaches the account log as agent_changed carrying removed_at: the event writes the value, it is
 * not a hint to read the identity. Null: not a removal.
 */
export function readIdentityRemoval(payload: unknown): string | null {
  const raw = payload as { removed_at?: unknown } | null
  if (raw?.removed_at === undefined || raw.removed_at === null) return null
  if (typeof raw.removed_at !== 'string' || !Number.isFinite(Date.parse(raw.removed_at))) throw new Error('an identity removal requires its removed_at')
  return raw.removed_at
}

export function readRevisionResourceKey(
  payload: unknown,
  event: AccountRevisionEvent,
): { chatId: string; entityId: string | null } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`${event} revision payload is malformed`)
  }
  const key = payload as { chat_id?: unknown; entity_id?: unknown; user_id?: unknown }
  if (typeof key.chat_id !== 'string' || !key.chat_id) {
    throw new Error(`${event} revision payload requires chat_id`)
  }
  if (key.entity_id !== undefined && (typeof key.entity_id !== 'string' || !key.entity_id)) {
    throw new Error(`${event} revision payload has malformed entity_id`)
  }
  // @@@membership-resource-key - Row-trigger revisions name the member with user_id; broadcasts use entity_id.
  if (event === 'chat_members_changed' && key.user_id !== undefined) {
    if (typeof key.user_id !== 'string' || !key.user_id) {
      throw new Error(`${event} revision payload has malformed user_id`)
    }
    if (key.entity_id !== undefined && key.entity_id !== key.user_id) {
      throw new Error(`${event} revision payload has conflicting member ids`)
    }
    return { chatId: key.chat_id, entityId: key.user_id }
  }
  return { chatId: key.chat_id, entityId: key.entity_id ?? null }
}

// chat_members_changed distinguishes roster mutations from the row owner's private state.
// Revisions written before kind was introduced retain roster semantics.
// sync_since 给每条 payload 并上 tombstone(= TG_OP 'DELETE'),这是分辨「退出」与「加入/行更新」的唯一依据。
// memberId 为 null = 不知道是谁变了(调用方按整读处理)。
export function readMemberRosterRevision(
  payload: unknown,
): { chatId: string; memberId: string | null; left: boolean; own: boolean } {
  const key = readRevisionResourceKey(payload, 'chat_members_changed')
  const { tombstone, kind } = payload as { tombstone?: unknown; kind?: unknown }
  if (kind !== undefined && kind !== 'roster' && kind !== 'own') throw new Error('chat_members_changed revision has unknown kind')
  if (typeof tombstone !== 'boolean') throw new Error('chat_members_changed revision requires boolean tombstone')
  return { chatId: key.chatId, memberId: key.entityId, left: tombstone, own: kind === 'own' }
}
