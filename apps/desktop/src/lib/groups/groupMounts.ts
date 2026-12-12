import {
  listMyMounts,
  mountGroupFolder,
  mountsOf,
  unmountGroupFolder,
  type GroupMount,
  type GroupMountPlace,
  type GroupMountsRpcClient,
} from '@gugu/core/cloud/groupMounts'
import { useSyncExternalStore } from 'react'
import { replica, useReplica, type Reading } from '../replica'
import { chatNamesVersion, readChatSummaries, subscribeChatNames } from '../chatSummariesBridge'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'
import { agentConversationOf, useOwnedAgentEntries } from '../ownedAgentConversation'
import { identityDb } from '../supabase'

export { mountsOf }
export type { GroupMount, GroupMountPlace }

/**
 * My mounts across chats, including private Agent chats, on every device of my account (identity.list_my_mounts). The one read of "which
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

/** My mounts on this group as a reading (unknown until the first read). */
export function useGroupMounts(chatId: string | null): Reading<GroupMount[]> {
  const reading = useReplica(myMounts, chatId ? [] : null)
  if (!chatId || reading.state !== 'value') return reading as Reading<GroupMount[]>
  return { ...reading, value: mountsOf(reading.value, chatId) }
}

const noSubscription = () => () => {}

/** A standalone task's mounts live on its Agent's private chat. Group and human DM mounts belong to their own chat. */
export function useAgentCreationMounts(chatId: string | null): Reading<GroupMount[]> {
  const reading = useReplica(myMounts, [])
  const identities = readIdentityDirectoryBridge()
  useSyncExternalStore(chatId ? noSubscription : subscribeChatNames, chatNamesVersion, () => 0)
  useOwnedAgentEntries()
  useSyncExternalStore(chatId ? noSubscription : identities?.subscribe ?? noSubscription,
    () => identities?.getSnapshot() ?? null, () => null)
  if (reading.state !== 'value') return reading
  if (chatId) return { ...reading, value: mountsOf(reading.value, chatId) }

  const chats = readChatSummaries()
  const taskMounts = reading.value.filter(mount => {
    const chat = chats?.get(mount.chatId)
    return agentConversationOf(chat?.kind, chat?.peerUserId)
  })
  return { ...reading, value: taskMounts }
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
