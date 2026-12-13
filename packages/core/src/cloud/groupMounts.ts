/**
 * A group's folders: a mount is (device, path, group) on the account (identity.group_mounts). The device keeps no copy;
 * adding or removing one is one call naming the device (any of the account's devices). The same path may be mounted on
 * any number of groups. Paths are only ever read by their owner; other members of a group see only how many folders
 * each member mounted there (chat.list_group_mounts). A change moves the account revision (`device_changed`,
 * resource `{device_id, kind:'mounts'}`).
 */
export const LAST_AGENT_MOUNT_SETTING = 'last_agent_mount_by_group'

type RpcResult = { data: unknown; error: { message: string } | null }

/** An identity-schema client. */
export interface GroupMountsRpcClient {
  rpc(fn: 'list_my_mounts'): PromiseLike<RpcResult>
  rpc(fn: 'mount_group_folder' | 'unmount_group_folder', args: { p_device_id: string; p_chat_id: string; p_path: string }): PromiseLike<RpcResult>
}

/** A chat-schema client. */
export interface GroupMountCountsRpcClient {
  rpc(fn: 'list_group_mounts', args: { p_chat_id: string }): PromiseLike<RpcResult>
}

export type GroupMount = { chatId: string; deviceId: string; path: string; createdAt: string }
export type GroupMountCount = { userId: string; folderCount: number }
export type GroupMountPlace = { deviceId: string; chatId: string; path: string }

function text(value: unknown, fn: string, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${fn}: row has no ${field}`)
  return value
}

function rows(fn: string, data: unknown): Record<string, unknown>[] {
  if (!Array.isArray(data)) throw new Error(`${fn}: response must be an array`)
  return data.map((row) => {
    if (!row || typeof row !== 'object') throw new Error(`${fn}: row is missing`)
    return row as Record<string, unknown>
  })
}

/** identity.list_my_mounts: my mounts in the groups I am in, on every device of my account. */
export async function listMyMounts(client: GroupMountsRpcClient): Promise<GroupMount[]> {
  const { data, error } = await client.rpc('list_my_mounts')
  if (error) throw new Error(`list_my_mounts: ${error.message}`)
  return rows('list_my_mounts', data).map((row) => {
    const createdAt = text(row.created_at, 'list_my_mounts', 'created_at')
    if (!Number.isFinite(Date.parse(createdAt))) throw new Error('list_my_mounts: row has an invalid created_at')
    return {
      chatId: text(row.chat_id, 'list_my_mounts', 'chat_id'),
      deviceId: text(row.device_id, 'list_my_mounts', 'device_id'),
      path: text(row.path, 'list_my_mounts', 'path'),
      createdAt: new Date(createdAt).toISOString(),
    }
  })
}

/** My mounts on one group, in the order they were made. */
export function mountsOf(mounts: readonly GroupMount[], chatId: string): GroupMount[] {
  return mounts.filter((mount) => mount.chatId === chatId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

async function changeMount(client: GroupMountsRpcClient, fn: 'mount_group_folder' | 'unmount_group_folder', place: GroupMountPlace): Promise<boolean> {
  const { data, error } = await client.rpc(fn, { p_device_id: place.deviceId, p_chat_id: place.chatId, p_path: place.path })
  if (error) throw new Error(`${fn}: ${error.message}`)
  if (typeof data !== 'boolean') throw new Error(`${fn}: response must be a boolean`)
  return data
}

/** Mount a folder of one of my devices on a group I am in. True = it was not mounted there before. */
export function mountGroupFolder(client: GroupMountsRpcClient, place: GroupMountPlace): Promise<boolean> {
  return changeMount(client, 'mount_group_folder', place)
}

/** Unmount it. True = it was mounted there. */
export function unmountGroupFolder(client: GroupMountsRpcClient, place: GroupMountPlace): Promise<boolean> {
  return changeMount(client, 'unmount_group_folder', place)
}

/** chat.list_group_mounts: how many folders each member mounted on a group I am in (never their paths). */
export async function listGroupMountCounts(client: GroupMountCountsRpcClient, chatId: string): Promise<GroupMountCount[]> {
  const { data, error } = await client.rpc('list_group_mounts', { p_chat_id: chatId })
  if (error) throw new Error(`list_group_mounts: ${error.message}`)
  return rows('list_group_mounts', data).map((row) => {
    // A count is a bigint in the database: PostgREST may send it as a string.
    const folderCount = typeof row.folder_count === 'number' || typeof row.folder_count === 'string' ? Number(row.folder_count) : Number.NaN
    if (!Number.isInteger(folderCount) || folderCount < 0) throw new Error('list_group_mounts: row has no folder_count')
    return { userId: text(row.user_id, 'list_group_mounts', 'user_id'), folderCount }
  })
}
