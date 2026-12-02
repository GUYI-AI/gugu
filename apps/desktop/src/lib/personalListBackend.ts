import { chatDb } from './supabase'

/** Released community backends support the previous RPC signatures. Only an
 * absent entry point negotiates that protocol; transport and SQL errors propagate. */
export async function readListRows(ids: readonly string[], signal: AbortSignal) {
  const chatIds = [...ids]
  const answer = await chatDb.rpc('list_rows_v2', { p_chat_ids: chatIds, p_limit: ids.length }).abortSignal(signal)
  return answer.error?.code === 'PGRST202'
    ? chatDb.rpc('list_rows', { p_chat_ids: chatIds, p_limit: ids.length }).abortSignal(signal) : answer
}

export async function readListSnapshot(signal: AbortSignal) {
  const answer = await chatDb.rpc('sync_snapshot_v2').abortSignal(signal)
  return answer.error?.code === 'PGRST202'
    ? chatDb.rpc('sync_snapshot', { p_attention: true }).abortSignal(signal) : answer
}

export async function renewListListener(signal: AbortSignal): Promise<string | null> {
  const { data, error } = await chatDb.rpc('listen_for_list_heads').abortSignal(signal)
  if (error?.code === 'PGRST202') return null
  if (error) throw error
  if (data !== null && typeof data !== 'string') throw new Error('Invalid list router generation')
  return data
}
