import { chatDb } from './supabase'
import { knownChatKind, noteChatKinds } from './chatKinds'

/** The list's kind (`chatKinds`); a chat it has not written is read once. */
async function chatKind(chatId: string): Promise<string | undefined> {
  const known = knownChatKind(chatId)
  if (known) return known
  const { data, error } = await chatDb
    .from('chats')
    .select('kind')
    .eq('id', chatId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const kind = (data as { kind?: unknown } | null)?.kind
  if (typeof kind === 'string') noteChatKinds([{ id: chatId, kind }])
  return typeof kind === 'string' ? kind : undefined
}

export async function requireThreadCapableChat(chatId: string, operation: string): Promise<void> {
  const kind = await chatKind(chatId)
  if (kind !== 'group') throw new Error(`${operation}: threads are only in groups (${chatId} is ${kind ?? 'unknown'})`)
}
