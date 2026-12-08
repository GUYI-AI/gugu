import type { Dispatch, SetStateAction } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { subscribeIdentities } from '../chatMessageWindowPublication'
import type { IdentityDirectorySnapshot, ProfileDirectorySnapshot } from '../identityDirectoryBridge'
import type { DisplayIdentity } from '../displayIdentity'
import { imSelectors, readChatRows, replaceChatRowsAndIdentities, type IdentityPublication, type AccountImRepository, type RosterPublication } from '../imRepository'
import { rendererLogger } from '../log'

const publicationLog = rendererLogger('im/first-frame')

/** Cached chats whose people are all known locally. A chat missing one is left out of the first frame (the account
 * read brings it back); it never takes the other rows with it. */
function readCompleteCachedChats(repository: AccountImRepository): ChatItem[] {
  const { chats, incomplete } = splitCachedChats(repository)
  if (incomplete.length > 0) publicationLog.error({ count: incomplete.length, chatIds: incomplete.slice(0, 20) }, 'cached chats reference people missing locally; left out of the first frame')
  return chats
}

/**
 * The stored list and its people when it is a whole list (see @@@durable-snapshot). Null when a row lacks its people,
 * or when nothing is stored: an empty table cannot tell "no conversations" from "not written", and the whole-list read
 * that settles it costs one request.
 */
export function readDurableList(repository: AccountImRepository): { rows: ChatItem[]; identities: DisplayIdentity[] } | null {
  const { chats, incomplete } = splitCachedChats(repository)
  return incomplete.length > 0 || chats.length === 0 ? null : { rows: chats, identities: Object.values(imSelectors.identitiesById(repository.snapshot())) }
}

function splitCachedChats(repository: AccountImRepository): { chats: ChatItem[]; incomplete: string[] } {
  const identities = imSelectors.identitiesById(repository.snapshot())
  const incomplete: string[] = []
  const chats = readChatRows(repository).filter((chat) => !chat.peer_user_id || !!identities[chat.peer_user_id] || (incomplete.push(chat.id), false))
  return { chats, incomplete }
}

// @@@local-first-frame — the list, its people and the stored rosters paint from the local store as soon as it is read, and the list counts as
// loaded from then on: names, topics and the open conversation draw from these rows. Whatever the account initialization
// still waits on (a snapshot rebuild after an update, message alignment) runs behind this frame.
export function paintLocalChats(repository: AccountImRepository, list: {
  chatsRef: { current: ChatItem[] }
  projection: { seedFromCache(chats: readonly ChatItem[]): void }
  setChats: Dispatch<SetStateAction<ChatItem[]>>
  setChatsLoad: Dispatch<SetStateAction<'unread' | 'idle' | 'loading' | 'failed'>>
}): void {
  const cached = readCompleteCachedChats(repository)
  // Nothing local (a new device): the account read is what the list waits for, so it shows loading, not "no conversations".
  if (cached.length === 0) { if (list.chatsRef.current.length === 0) list.setChatsLoad((state) => state === 'unread' ? 'loading' : state); return }
  list.chatsRef.current = cached
  list.projection.seedFromCache(cached) // durable snapshot = 上一次会话的服务端投影 (#4314)
  list.setChats(cached)
  list.setChatsLoad((state) => state === 'unread' ? 'idle' : state)
}

/** openImRepository's `loaded` hook: local rows are readable, so unless this open was superseded, publish them. */
export function publishLocalFirstFrame(
  repository: AccountImRepository,
  isCurrent: () => boolean,
  onIdentities: (identities: IdentityDirectorySnapshot) => void,
  onProfiles: (profiles: ProfileDirectorySnapshot) => void,
  onRosters: (rosterIds: Readonly<Record<string, readonly string[]>>) => void,
  paint: (repository: AccountImRepository) => void,
): void {
  if (!isCurrent()) return
  subscribeIdentities(repository, onIdentities, onProfiles) // people (incl. my own avatar) resolve from local rows too
  repository.subscribe(imSelectors.rosterIds, onRosters)
  paint(repository)
}

export function publishChatSnapshot(
  repository: AccountImRepository,
  chats: readonly ChatItem[] | (() => readonly ChatItem[]),
  identities: IdentityPublication,
  isConversationDeleted?: (id: string) => boolean,
  rosters?: RosterPublication,
): Promise<void> {
  return replaceChatRowsAndIdentities(repository, chats, identities, isConversationDeleted, rosters)
}
