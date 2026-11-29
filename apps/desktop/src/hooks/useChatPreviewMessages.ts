import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { chatService } from '../lib/chat'
import { readMessagePage } from '../lib/messageIngest'
import { messageWindow } from '../lib/messageWindows'
import { replica, useReplica, type Reading } from '../lib/replica'
import { maxMainlineSeq } from '../store/chatMessageWindow'

const COUNT = 5

/**
 * A chat's last messages, as its hover card shows them. The local message store holds every listed chat, topics
 * included, kept current by the account's revisions: its window paints at once, and its newest page answers when the
 * store covers it. Only a page the store does not cover (history from before this device) is read from the existing
 * history query, once; its rows enter the store, so the next hover is local.
 */
const chatPreview = replica({
  name: 'chat-preview',
  scope: 'account',
  keep: 5 * 60_000,
  // The store is on this device: offline, a covered page still answers; an uncovered one fails loud.
  networkMode: 'always',
  local: (accountId: string, chatId: string) => {
    const rows = messageWindow(accountId, chatId)?.slice(-COUNT)
    return rows?.length ? rows : undefined
  },
  read: async (accountId: string, chatId: string): Promise<MessageItem[]> => {
    const tail = maxMainlineSeq(messageWindow(accountId, chatId) ?? [])
    if (tail) {
      const page = await readMessagePage(accountId, { chatId, beforeSeq: tail + 1, limit: COUNT })
      if (page.covered) return page.rows
    }
    return chatService.getMessages(chatId, accountId, 'initialLoad', COUNT)
  },
})

const NO_MESSAGES: Reading<MessageItem[]> = { state: 'value', value: [], stale: false, error: null }

/** A chat without a last message has nothing to read. */
export function useChatPreviewMessages(chat: ChatItem): Reading<MessageItem[]> {
  const reading = useReplica(chatPreview, chat.last_message_at ? [chat.id] : null)
  return chat.last_message_at ? reading : NO_MESSAGES
}
