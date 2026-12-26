import { rendererLogger } from '../log'
import { subscribeMessageGone } from '../messageGone'
import { replica } from '../replica'
import { chatDb } from '../supabase'

/** The most chat.unread_counts takes in one call. */
const MAX_IDS = 200
/** Rows drawn, or pushed to, about together are answered by one call; a burst of messages is not a call each. */
const GATHER_MS = 200

type Waiting = { resolve: (count: number | null) => void; reject: (error: unknown) => void }
let waiting = new Map<string, Waiting[]>()
/** False once the server has said it has no such function (a server not upgraded yet): its rows keep their dot. */
let served = true

async function answer(batch: Map<string, Waiting[]>): Promise<void> {
  const each = (act: (chatId: string, one: Waiting) => void) => batch.forEach((all, chatId) => all.forEach(one => act(chatId, one)))
  try {
    const { data, error } = await chatDb.rpc('unread_counts', { p_chat_ids: [...batch.keys()] })
    if (error?.code === 'PGRST202') {
      served = false
      rendererLogger('unread-counts').warn({ error: error.message }, 'this server cannot count unread messages')
      return each((_, one) => one.resolve(null))
    }
    if (error) throw error
    const counts = new Map((data as { chat_id: string; unread: number }[]).map(row => [row.chat_id, row.unread]))
    // A conversation left since it was asked for has no row.
    each((chatId, one) => one.resolve(counts.get(chatId) ?? null))
  } catch (error) { each((_, one) => one.reject(error)) }
}

function send(): void {
  const due = [...waiting]
  waiting = new Map()
  for (let i = 0; i < due.length; i += MAX_IDS) void answer(new Map(due.slice(i, i + MAX_IDS)))
}

function countOf(chatId: string): Promise<number | null> {
  if (!served) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    if (waiting.size === 0) setTimeout(send, GATHER_MS)
    waiting.set(chatId, [...waiting.get(chatId) ?? [], { resolve, reject }])
  })
}

/** How many unread messages a conversation's row stands for. Asked again when my read position or its head moves. */
export const unreadCount = replica({
  name: 'unreadCount',
  scope: 'account',
  fresh: Infinity,
  keep: 60_000,
  read: (_owner: string, chatId: string, _readTo: number, _head: number) => countOf(chatId),
})

// A message deleted leaves both positions where they were.
subscribeMessageGone(chatId => { void unreadCount.refresh(chatId) })
