import {
  listGroupMountCounts,
  listMyMounts,
  mountGroupFolder,
  unmountGroupFolder,
  type GroupMount,
  type GroupMountCount,
  type GroupMountCountsRpcClient,
  type GroupMountPlace,
  type GroupMountsRpcClient,
} from '@gugu/core/cloud/groupMounts'
import { replica, useReplica, valueOf, type Reading } from '../replica'
import { chatDb, identityDb } from '../supabase'

export type { GroupMount, GroupMountCount, GroupMountPlace }

/**
 * My mounts in the groups I am in, on every device of my account (identity.list_my_mounts). The one read of "which
 * folders does a group have" for this account: group details, agent creation and App places read it. Kept current by
 * the account revision (`device_changed`, kind `mounts`: store/devices.tsx rereads it) and by this window's own writes.
 */
export const myMounts = replica({
  name: 'myMounts',
  scope: 'account',
  // @@@supabase-boundary narrow - identity.list_my_mounts (only the caller's own rows).
  read: () => listMyMounts(identityDb as unknown as GroupMountsRpcClient),
  fresh: Infinity,
  refreshOnFocus: true,
  persist: { maxBytes: 16384, maxEntries: 1 },
})

/** How many folders each member mounted on a group (chat.list_group_mounts; never their paths). */
export const groupMountCounts = replica({
  name: 'groupMountCounts',
  scope: 'account',
  // @@@supabase-boundary narrow - chat.list_group_mounts (members of the group only).
  read: (_owner, chatId: string) => listGroupMountCounts(chatDb as unknown as GroupMountCountsRpcClient, chatId),
  fresh: 0,
})

/** My mounts on this group, in the order they were made. */
export function mountsOf(mounts: readonly GroupMount[], chatId: string): GroupMount[] {
  return mounts.filter((mount) => mount.chatId === chatId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** My mounts on this group as a reading (unknown until the first read). */
export function useGroupMounts(chatId: string | null): Reading<GroupMount[]> {
  const reading = useReplica(myMounts, chatId ? [] : null)
  if (!chatId || reading.state !== 'value') return reading as Reading<GroupMount[]>
  return { ...reading, value: mountsOf(reading.value, chatId) }
}

/** My mounts on this group held now (outside React); [] before the first read. */
export function peekMountsOf(chatId: string): GroupMount[] {
  return mountsOf(valueOf(myMounts.peek()) ?? [], chatId)
}

/** Mount a folder of one of my devices on a group; the list is read again once the write is done. */
export async function mountFolder(place: GroupMountPlace): Promise<void> {
  // @@@supabase-boundary narrow - identity.mount_group_folder.
  await mountGroupFolder(identityDb as unknown as GroupMountsRpcClient, place)
  await myMounts.reread()
}

export async function unmountFolder(place: GroupMountPlace): Promise<void> {
  // @@@supabase-boundary narrow - identity.unmount_group_folder.
  await unmountGroupFolder(identityDb as unknown as GroupMountsRpcClient, place)
  await myMounts.reread()
}
