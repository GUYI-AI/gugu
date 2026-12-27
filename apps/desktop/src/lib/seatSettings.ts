import { dbPayload } from '@gugu/core/cloud/supabase'
import { chatDb } from './supabase'
import type { Setting } from '@gugu/core/shared/chat-list/conversation'

/** My seat's pin or mute, read back as the settings version it committed (the server moves it). */
export async function commitSeatSettings(chatId: string, userId: string, set: Setting): Promise<number> {
  const { data, error } = await chatDb.from('chat_members').update(dbPayload(set))
    .eq('chat_id', chatId).eq('user_id', userId).select('settings_version').single()
  if (error) throw new Error(error.message)
  const version = (data as { settings_version?: unknown } | null)?.settings_version
  if (typeof version !== 'number') throw new Error('a seat settings write answered without its settings version')
  return version
}
