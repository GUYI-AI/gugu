import { chatDb } from '../supabase'

/** How many calls one ask brings: the most gugu-supabase #645 allows. */
export const NEXT_CALLS_BATCH = 99

/**
 * The seqs of my next calls in `chatId` after `after`, at most NEXT_CALLS_BATCH, ascending: the same calls first_call is
 * taken from (gugu-supabase #645, list_attention's next_calls). Bounded by `after`, not by my read position, so it still
 * answers after the opening read the conversation to its tail. Fewer than a batch means there are no more.
 */
export async function readNextCalls(chatId: string, after: number): Promise<number[]> {
  const { data, error } = await chatDb.rpc('list_attention', { p_chat_ids: [chatId], p_after: after, p_limit: NEXT_CALLS_BATCH })
  if (error) throw error
  const rows = data as { chat_id?: unknown; next_calls?: unknown }[] | null
  const seqs = rows?.find(row => row.chat_id === chatId)?.next_calls
  if (!Array.isArray(seqs) || seqs.length > NEXT_CALLS_BATCH
    || seqs.some((seq, i) => typeof seq !== 'number' || !Number.isInteger(seq) || seq <= (i ? seqs[i - 1] as number : after))) {
    throw new Error(`list_attention for ${chatId} after ${after} has malformed next_calls`)
  }
  return seqs as number[]
}
