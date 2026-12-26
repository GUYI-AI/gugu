import { useEffect, useMemo } from 'react'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { AccountImRepository } from '../lib/imRepository'
import { subscribeRoomChanges } from '../lib/roomChanges'
import { isAppActive, subscribeAppActive } from '../lib/onScreenChat'
import { conversationRoster, isConversationCurrent } from '../lib/conversationChannel'
import { heldRoster, onRosterCells, rosterVersion, subscribeRosterChanges } from '../lib/rosterChanges'
import { chatService } from '../lib/chat'
import { openConversation, refreshStoredRange, type OpenedConversation } from '../lib/conversationReads'
import { seedCacheFromDisk } from './chatDiskWindow'
import { prefetchMessages, readMessagePage } from '../lib/messageIngest'
import { conversationOpened, heldConversationEv, reopenConversation } from '../lib/conversationChannel'
import { messageWindow } from '../lib/messageWindows'

import { ChatWindowCache } from './chatWindowCache'
import type { ChatHistoryWindow, FetchHistoryPage } from './chatHistoryWindow'
import { INITIAL_PAGE } from './chatMessageWindow'

/** Retry the conversation's read owner, including its live cursor; a closed chat still uses a bounded page read. */
export async function refreshConversationWindow(options: {
  chatId: string; userId: string; revalidating: Set<string>
  track: (chatId: string, read: Promise<MessageItem[]>) => Promise<MessageItem[]>
  commit: (rows: MessageItem[]) => void
}): Promise<void> {
  const { chatId, userId, revalidating, track, commit } = options
  if (await reopenConversation(userId, chatId)) return
  revalidating.add(chatId)
  try {
    commit(await track(chatId, chatService.getMessages(chatId, userId, 'initialLoad', INITIAL_PAGE)))
  } finally { revalidating.delete(chatId) }
}

export function useChatWindowCache(accountId: string | null, chats: { current: readonly ChatItem[] }) {
  const cache = useMemo(() => new ChatWindowCache(accountId, id => chats.current.find(row => row.id === id)?.kind === 'group',
    id => accountId ? conversationRoster(accountId, id) : null, (id) => {
      if (!accountId) return { known: -1 }
      const held = heldRoster(accountId, id)
      return { known: rosterVersion(accountId, id), ...(held ? { held } : {}) }
    }, id => {
      if (!accountId || !isAppActive() || !isConversationCurrent(accountId, id)) return false
      const chat = chats.current.find(row => row.id === id)
      return chat?.kind === 'group' || (chat?.kind === 'topic' && chats.current.some(group => group.id === chat.source_chat_id))
    }), [accountId, chats])
  useEffect(() => {
    const stops = [
      subscribeAppActive(() => { if (!isAppActive()) cache.releasePrevious() }),
      subscribeRoomChanges((viewer, chatId, kind, v, seats) => { if (viewer === accountId && kind === 'roster') cache.rosterSaid(chatId, v, seats) }),
      // The roster cell moved some other way (a whole read): seeds behind it follow, or are not drawn.
      subscribeRosterChanges((viewer, changes) => { if (viewer === accountId) for (const chatId of new Set(changes.map(change => change.chatId))) cache.rosterMoved(chatId) }),
      onRosterCells((viewer, chatIds) => { if (viewer === accountId) for (const chatId of chatIds) cache.rosterMoved(chatId) }),
    ]
    return () => { for (const stop of stops) stop(); cache.releasePrevious(); cache.clearReadSeeds() }
  }, [accountId, cache])
  return { cache, subscribeChatWindow: cache.subscribe }
}

export type WindowObserver = {
  current: () => boolean
  painted: () => void
  ready: (hasMoreOlder?: boolean) => void
}

/**
 * Open a conversation's window (topics and blocks too): paint what is stored at once, then one open_chat, which
 * answers only what changed since the stored ranges' numbers and the newest messages if the stored tail is behind.
 * The rows reach the window through the store; `commit` shows the stored window as of that answer.
 */
export async function openConversationWindow(options: {
  chatId: string; userId: string; cache: Map<string, MessageItem[]>
  getRepository: () => Promise<AccountImRepository>
  observer: WindowObserver
  commit: (rows: MessageItem[], hasMoreOlder: boolean) => void
}): Promise<OpenedConversation> {
  const { chatId, userId, cache, observer } = options
  const stale = () => unwanted(chatId)
  const repository = await options.getRepository()
  if (!observer.current()) throw stale()
  // @@@unlisted-window - the account's start reads into memory only what its list holds. A conversation outside it (a topic
  // I read without a seat) is read here, before open_chat: "nothing changed" carries no rows to show.
  if (!messageWindow(userId, chatId)?.length) {
    await prefetchMessages(userId, [chatId])
    if (!observer.current()) throw stale()
  }
  seedCacheFromDisk(cache, repository, chatId)
  if (cache.get(chatId)?.some(row => row.seq >= 0)) observer.painted()
  const opened = await openConversation(userId, chatId)
  if (!observer.current()) throw stale()
  const rows = messageWindow(userId, chatId) ?? []
  const hasMoreOlder = (rows[0]?.seq ?? 1) > 1
  options.commit(rows, hasMoreOlder)
  observer.ready(hasMoreOlder)
  return opened
}

/** The window gave the read up: the same AbortError a closed conversation's open ends with. */
const unwanted = (chatId: string) => new DOMException(`Chat ${chatId} is no longer observed`, 'AbortError')

/**
 * @@@one-page-read — one page of the main stream, either way (older: below `beforeSeq`, newer: above `afterSeq`): the
 * stored rows when a stored range covers it and the conversation's attached channel holds it; a range behind that number
 * first reads what changed in the span since (changed_in, @@@range-ev). Uncovered, or the conversation not open: the
 * network. A conversation still opening (its open_chat confirms the stored ranges) is waited for. A window that no longer
 * wants the page (`current`: closed, or another read replaced this one while it waited) sends nothing to the network.
 */
async function readHistoryPage(userId: string, chatId: string, page: { beforeSeq?: number; afterSeq?: number; limit: number },
  current: () => boolean = () => true): Promise<MessageItem[]> {
  await conversationOpened(userId, chatId)
  const local = await readMessagePage(userId, { chatId, ...page })
  if (!current()) throw unwanted(chatId)
  const held = heldConversationEv(userId, chatId)
  if (local.covered && held !== null) {
    const first = local.rows[0]
    if (!first || (local.ev ?? 0) >= held) return local.rows
    await refreshStoredRange(userId, { chatId, threadRootId: null, fromSeq: page.afterSeq !== undefined ? page.afterSeq + 1 : first.seq,
      toSeq: page.beforeSeq !== undefined ? page.beforeSeq - 1 : local.rows[local.rows.length - 1]!.seq, ev: local.ev ?? 0 }, held)
    return (await readMessagePage(userId, { chatId, ...page })).rows
  }
  return page.afterSeq !== undefined ? chatService.getMessages(chatId, userId, 'loadNewer', page.limit, undefined, page.afterSeq)
    : chatService.getMessages(chatId, userId, page.beforeSeq !== undefined ? 'loadOlder' : 'initialLoad', page.limit, page.beforeSeq)
}

/** The main-line message at `seq`, read the way a history page is; null when it is gone or hidden from me. */
export async function readMainMessageAt(userId: string, chatId: string, seq: number): Promise<MessageItem | null> {
  const rows = await readHistoryPage(userId, chatId, { beforeSeq: seq + 1, limit: 1 })
  return rows.find(row => row.seq === seq) ?? null
}

/** The existing history controller owns both primary and scoped pagination. */
export function fetchChatHistoryPage(userId: string): FetchHistoryPage {
  return (chatId, way, cursor, limit, current) => readHistoryPage(userId, chatId,
    way === 'older' ? { beforeSeq: cursor, limit } : way === 'newer' ? { afterSeq: cursor, limit } : { limit }, current)
}

export function restoreChatHistoryAnchor(window: ChatHistoryWindow, userId: string, messageId: string): Promise<boolean> {
  return window.restoreAnchor(async (chatId, current) => {
    const stored = (await readMessagePage(userId, { ids: [messageId], limit: 1 })).rows[0]
    if (!current()) throw unwanted(chatId)
    const anchor = stored?.chat_id === chatId ? stored : await chatService.getMessageById(messageId, userId)
    if (!anchor || anchor.chat_id !== chatId || anchor.thread_root_id) throw new Error('Saved conversation message is no longer available')
    const [older, newer] = await Promise.all([
      readHistoryPage(userId, chatId, { beforeSeq: anchor.seq + 1, limit: 20 }, current),
      readHistoryPage(userId, chatId, { afterSeq: anchor.seq, limit: 20 }, current),
    ])
    const messages = mergeMessagesById(older, newer, chatId)
    if (!messages.some((row) => row.id === messageId)) throw new Error('Saved conversation message is no longer visible')
    return { messages, hasNewer: newer.length === 20 }
  })
}
