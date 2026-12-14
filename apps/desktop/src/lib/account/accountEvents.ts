import type { ContactGroup } from '@gugu/core/shared/types/contacts'
import { rendererLogger } from '../log'

const log = rendererLogger('account/log')

/** One row of the account log: what changed for this account, in order (accountLog.ts). */
export type AccountRevisionOperation = {
  revision: string
  event: string
  payload: unknown
}

/** The events somebody here reads. The log carries others; they are passed over. */
export const ACCOUNT_REVISION_EVENTS = [
  'agent_changed', 'chat_meta_changed', 'device_changed', 'friend_requests_changed', 'friendship_changed',
  'group_invitations_changed', 'message_file_changed', 'workspace_changed',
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
  const key = payload as { chat_id?: unknown; entity_id?: unknown }
  if (typeof key.chat_id !== 'string' || !key.chat_id) {
    throw new Error(`${event} revision payload requires chat_id`)
  }
  if (key.entity_id !== undefined && (typeof key.entity_id !== 'string' || !key.entity_id)) {
    throw new Error(`${event} revision payload has malformed entity_id`)
  }
  return { chatId: key.chat_id, entityId: key.entity_id ?? null }
}

// #7257 workspace_changed 由 workspace_items 的行触发器发(publish_workspace_revision),entity_id 总是那份文件。
// App 页面听到的是「这几份文件现在什么样」:按群收拢成一批，缺 entity_id 当畸形载荷响亮失败(不退回整表重拉)。
export function readWorkspaceChanges(payloads: readonly unknown[]): { chatId: string; itemIds: string[] }[] {
  const byChat = new Map<string, Set<string>>()
  for (const payload of payloads) {
    const key = readRevisionResourceKey(payload, 'workspace_changed')
    if (!key.entityId) throw new Error('workspace_changed revision requires entity_id')
    const ids = byChat.get(key.chatId) ?? new Set<string>()
    ids.add(key.entityId)
    byChat.set(key.chatId, ids)
  }
  return [...byChat].map(([chatId, ids]) => ({ chatId, itemIds: [...ids] }))
}

// agent_changed names whose account changed (agent_user_id: an agent's row to its owner; anyone's name, face or bio to the
// people who share a chat or a friendship with them). It names no chat: the change is to the person, wherever they are.
// Read in a subscriber, a batch at a time: one payload without agent_user_id is skipped and said, the rest still count.
export function readRenamedMembers(payloads: readonly unknown[]): string[] {
  return payloads.flatMap((payload) => {
    const id = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as { agent_user_id?: unknown }
    if (typeof id.agent_user_id === 'string' && id.agent_user_id) return [id.agent_user_id]
    log.warn({ payload }, 'agent_changed revision skipped: it has no agent_user_id')
    return []
  })
}

// device_changed 的 resource_key 带 device_id 和 kind:'row' = 那一行变了(设备行触发器),'mounts' = 那一台挂在群上的
// 文件夹变了(mount_group_folder / unmount_group_folder)。'projects' = 旧客户端还在发布的项目表(这一版不读它)。
// 没有 kind(之前落的行)= 行和挂载都可能变了。tombstone = 那一行被删。客户端据此只读变了的那一样、只读那一台。
export function readDeviceRevision(
  payload: unknown,
): { deviceId: string; row: boolean; mounts: boolean; removed: boolean } {
  const raw = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as { device_id?: unknown; kind?: unknown; tombstone?: unknown }
  if (typeof raw.device_id !== 'string' || !raw.device_id) throw new Error('device_changed revision requires device_id')
  if (raw.kind !== undefined && raw.kind !== 'row' && raw.kind !== 'mounts' && raw.kind !== 'projects') throw new Error('device_changed revision has unknown kind')
  if (typeof raw.tombstone !== 'boolean') throw new Error('device_changed revision requires boolean tombstone')
  return { deviceId: raw.device_id, row: raw.kind === undefined || raw.kind === 'row', mounts: raw.kind === undefined || raw.kind === 'mounts', removed: raw.tombstone }
}
