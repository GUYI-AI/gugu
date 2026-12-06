import { chatDb } from '../supabase'
import { readSignal, replica } from '../replica'

/**
 * Stars are private: a person writes them through chat.message_star_set and reads them only through message_search_as.
 * Whether one message is starred is that search: my starred messages of its chat at or below its seq, the newest one.
 */
export const messageStarred = replica({
  name: 'messageStarred',
  scope: 'account',
  keep: 5 * 60_000,
  read: async (_owner, chatId: string, seq: number, messageId: string): Promise<boolean> => {
    const { data, error } = await chatDb.rpc('message_search_as', { p_chat_id: chatId, p_query: '', p_before_seq: seq + 1,
      p_limit: 1, p_starred: true, p_with_topics: false }).abortSignal(readSignal())
    if (error) throw new Error(error.message)
    return (data as { id: string }[]).some(row => row.id === messageId)
  },
})

const listeners = new Set<() => void>()

/** Hear that a star changed: a search that filters by stars reads again. */
export function subscribeStarChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export async function setMessageStar(message: { chat_id: string; seq: number; id: string }, starred: boolean): Promise<void> {
  const entry = messageStarred.at(message.chat_id, message.seq, message.id)
  const { error } = await chatDb.rpc('message_star_set', { p_message_id: message.id, p_starred: starred })
  if (error) throw new Error(error.message)
  entry.set(starred)
  for (const listener of listeners) listener()
}
