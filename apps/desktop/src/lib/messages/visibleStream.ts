import { chatDb } from '../supabase'

/** The unread anchor, both pages, the visible end and the badge count share one visibility boundary. */
export function streamVisibilityFilter(chatId: string, userId: string, select: string) {
  const query = chatDb.from('messages_view').select(select)
    .eq('chat_id', chatId).is('deleted_at', null)
    .not('deleted_for_user_ids', 'cs', JSON.stringify([userId]))
  return query.is('thread_root_id', null).eq('is_imported_history_root', false)
}
