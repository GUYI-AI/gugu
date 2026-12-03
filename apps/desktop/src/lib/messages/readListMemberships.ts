import { chatDb } from '../supabase'

type MemberRow = Record<string, unknown> & { chat_id: string; user_id: string }

/** A batch bounds the number of conversations, while PostgREST caps the number of returned seats.
 * Read in primary-key order so joining or leaving a conversation cannot shift the next page's offset. */
export async function readListMemberships(chatIds: string[], signal: AbortSignal, nextPage: (depth: number) => void) {
  const rows: MemberRow[] = []
  let cursor: MemberRow | undefined
  let depth = 0
  for (;;) {
    let query = chatDb.rpc('list_conversation_memberships', { p_chat_ids: chatIds }, { count: 'exact' })
      .order('chat_id').order('user_id')
    if (cursor) {
      const chat = JSON.stringify(cursor.chat_id)
      const user = JSON.stringify(cursor.user_id)
      query = query.or(`chat_id.gt.${chat},and(chat_id.eq.${chat},user_id.gt.${user})`)
      nextPage(++depth)
    }
    const { data, count, error } = await query.abortSignal(signal)
    if (error) throw new Error(error.message)
    if (count == null || !Array.isArray(data)) throw new Error('Incomplete membership response')
    const page = data as MemberRow[]
    rows.push(...page)
    if (page.length === count) return rows
    const last = page.at(-1)
    if (!last || (last.chat_id === cursor?.chat_id && last.user_id === cursor.user_id)) {
      throw new Error('Membership pagination made no progress')
    }
    cursor = last
  }
}
