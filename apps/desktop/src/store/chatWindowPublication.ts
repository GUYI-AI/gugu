import { useMemo } from 'react'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AccountImRepository } from '../lib/imRepository'
import { chatService } from '../lib/chat'
import { openConversation, refreshStoredRange, type OpenedConversation } from '../lib/conversationReads'
import { seedCacheFromDisk } from './chatDiskWindow'
import { readMessageCoverage, readMessagePage } from '../lib/messageIngest'
import { messageWindow, setMessageWindow } from '../lib/messageWindows'

import { ChatWindowCache } from './chatWindowCache'
import type { ChatHistoryWindow, FetchHistoryPage } from './chatHistoryWindow'

export function useChatWindowCache(accountId?: string | null) {
  const cache = useMemo(() => new ChatWindowCache(accountId), [accountId])
  return { cache, subscribeChatWindow: cache.subscribe }
}

export type WindowObserver = {
  current: () => boolean
  painted: (rows: MessageItem[], hasMoreOlder?: boolean) => void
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
  const stale = () => new DOMException(`Chat ${chatId} is no longer observed`, 'AbortError')
  const repository = await options.getRepository()
  if (!observer.current()) throw stale()
  const disk = seedCacheFromDisk(cache, repository, chatId)
  if (disk) observer.painted(disk.rows, disk.hasMoreOlder)
  const opened = await openConversation(userId, chatId)
  if (!observer.current()) throw stale()
  const rows = messageWindow(userId, chatId) ?? []
  const hasMoreOlder = (rows[0]?.seq ?? 1) > 1
  options.commit(rows, hasMoreOlder)
  observer.ready(hasMoreOlder)
  return opened
}

/** The existing history controller owns both primary and scoped pagination. */
export function fetchChatHistoryPage(userId: string): FetchHistoryPage {
  return async (chatId, way, cursor, limit) => {
    if (way === 'older') {
      const local = await readMessagePage(userId, { chatId, beforeSeq: cursor, limit })
      if (local.covered) {
        // @@@range-ev — the covered rows are as of local.ev; the conversation is verified up to its newest range's ev.
        // Behind it: what changed in this span since local.ev comes from changed_in, and the page is read again.
        const verified = Math.max(0, ...(await readMessageCoverage(userId, chatId)).ranges
          .filter(range => !range.threadRootId).map(range => range.ev))
        const first = local.rows[0]
        if (!first || (local.ev ?? 0) >= verified) return local.rows
        await refreshStoredRange(userId, { chatId, threadRootId: null, fromSeq: first.seq,
          toSeq: cursor !== undefined ? cursor - 1 : local.rows[local.rows.length - 1]!.seq, ev: local.ev ?? 0 }, verified)
        return (await readMessagePage(userId, { chatId, beforeSeq: cursor, limit })).rows
      }
    }
    return way === 'newer'
      ? chatService.getMessages(chatId, userId, 'loadNewer', limit, undefined, cursor)
      : way === 'older' ? chatService.getMessages(chatId, userId, 'loadOlder', limit, cursor)
        : chatService.getMessages(chatId, userId, 'initialLoad', limit)
  }
}

export function restoreChatHistoryAnchor(window: ChatHistoryWindow, userId: string, messageId: string): Promise<boolean> {
  return window.restoreAnchor(async (chatId) => {
    const anchor = await chatService.getMessageById(messageId, userId)
    if (!anchor || anchor.chat_id !== chatId || anchor.thread_root_id) throw new Error('Saved conversation message is no longer available')
    const [older, newer] = await Promise.all([
      chatService.getMessages(chatId, userId, 'loadOlder', 20, anchor.seq + 1),
      chatService.getMessages(chatId, userId, 'loadNewer', 20, undefined, anchor.seq),
    ])
    const messages = mergeMessagesById(older, newer, chatId)
    if (!messages.some((row) => row.id === messageId)) throw new Error('Saved conversation message is no longer visible')
    return { messages, hasNewer: newer.length === 20 }
  })
}

/** Paint the bounded local thread before its ordinary network revalidation. The caller owns its race guard. */
export async function fetchThreadMessages(chatId: string, rootId: string, userId: string,
  publishLocal: (rows: MessageItem[]) => void): Promise<MessageItem[]> {
  const local = await readMessagePage(userId, { chatId, threadRootId: rootId, limit: 100 })
  if (local.rows.length) {
    setMessageWindow(userId, chatId, rootId, local.rows)
    publishLocal(local.rows)
  }
  return chatService.getThreadMessages(chatId, rootId, userId, 100)
}
