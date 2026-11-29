import type { ChatItem } from '@gugu/core/shared/types/chat'
import { fallbackChatName } from '@gugu/core/shared/ui/chatModels'
import type { ChatValue } from './chatProjectionAlgebra'
import { publishUnlistedChat } from './chatSummariesBridge'
import { chatDb } from './supabase'

/**
 * A topic is visible to every member of its source line; you join it by speaking (TopicAnchorCard 「仅可查看」).
 * The conversation list holds only chats you are a member of, so a topic you only see has no list row — yet the
 * main area and a chat block draw a chat from its row. This module is where such a topic gets one: opening it
 * reads its chat once (RLS: can_see_topic) and keeps the row here. Every by-id lookup of a chat to draw goes
 * through chatRowOf, and the session page gets its summary (publishUnlistedChat); a listed row wins as soon as you join.
 */
const rows = new Map<string, ChatItem>()

export function chatRowOf(chats: readonly ChatItem[], chatId: string | null | undefined): ChatItem | null {
  if (!chatId) return null
  return chats.find((chat) => chat.id === chatId) ?? rows.get(chatId) ?? null
}

/** The source chat of a topic opened while only seeing it; null for any other chat. */
export function seenTopicSource(chatId: string): string | null {
  return rows.get(chatId)?.source_chat_id ?? null
}

/** The row of a chat you can open: listed, or a topic you can see. Null when neither. */
export async function openableChatRow(chats: readonly ChatItem[], chatId: string): Promise<ChatItem | null> {
  const known = chatRowOf(chats, chatId)
  if (known) return known
  const { data, error } = await chatDb.from('chats')
    .select('id, public_id, kind, status, name, avatar_url, created_at, last_message_at, last_message_preview, next_message_seq, pinned_message_id, source_chat_id, source_message_id')
    .eq('id', chatId).eq('kind', 'topic').neq('status', 'archived').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const chat = data as ChatValue
  const row: ChatItem = {
    id: chat.id, public_id: chat.public_id, kind: chat.kind, status: chat.status,
    name: chat.name ?? fallbackChatName(chat.kind), avatar: chat.avatar_url,
    created_at: chat.created_at, last_message_at: chat.last_message_at, last_message_preview: chat.last_message_preview,
    unread_count: 0, pinned_message_id: chat.pinned_message_id, last_read_seq: 0, next_message_seq: chat.next_message_seq,
    source_chat_id: chat.source_chat_id, source_message_id: chat.source_message_id,
  }
  rows.set(chatId, row)
  // Before navigating: the session page places and draws a chat from its summary.
  publishUnlistedChat(row)
  return row
}
