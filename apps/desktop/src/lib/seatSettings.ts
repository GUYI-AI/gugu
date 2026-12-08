import type { Dispatch, SetStateAction } from 'react'
import { dbPayload } from '@gugu/core/cloud/supabase'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { chatDb } from './supabase'

export type SeatSettings = { is_pinned: boolean } | { notification_level: NotificationLevel }

/** My seat's pin or mute, read back as the settings version it committed (the server moves it). */
async function commitSeatSettings(chatId: string, userId: string, values: SeatSettings): Promise<number> {
  const { data, error } = await chatDb.from('chat_members').update(dbPayload(values))
    .eq('chat_id', chatId).eq('user_id', userId).select('settings_version').single()
  if (error) throw new Error(error.message)
  const version = (data as { settings_version?: unknown } | null)?.settings_version
  if (typeof version !== 'number') throw new Error('a seat settings write answered without its settings version')
  return version
}

/**
 * @@@seat-settings-hold — my pin or mute shows at once, one settings version ahead of the row it replaces, and is held
 * over older rows (mergeFetchedChatRow) until the server's row reaches the version this write commits. A rejected
 * write is undone only while the row still holds it: a newer row (another device) has the last word.
 */
export async function writeSeatSettings(chats: { readonly current: readonly ChatItem[] }, setChats: Dispatch<SetStateAction<ChatItem[]>>,
  chatId: string, userId: string, values: SeatSettings): Promise<void> {
  const previous = chats.current.find((chat) => chat.id === chatId)
  const version = previous?.settings_version ?? 0
  const level = previous?.notification_level ?? 'all'
  const undo = 'is_pinned' in values ? { is_pinned: previous?.is_pinned ?? false } : { notification_level: level, is_muted: previous?.is_muted ?? level === 'none' }
  const patch = (when: (chat: ChatItem) => boolean, fields: Partial<ChatItem>) =>
    setChats((rows) => rows.map((chat) => chat.id === chatId && when(chat) ? { ...chat, ...fields } : chat))
  patch(() => true, { ...values, ...('notification_level' in values ? { is_muted: values.notification_level === 'none' } : {}), settings_version: version + 1 })
  try {
    const committed = await commitSeatSettings(chatId, userId, values)
    patch((chat) => (chat.settings_version ?? 0) < committed, { settings_version: committed })
  } catch (error) {
    patch((chat) => chat.settings_version === version + 1, { ...undo, settings_version: version })
    throw error
  }
}
