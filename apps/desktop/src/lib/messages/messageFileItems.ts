import { chatDb } from '../supabase'

/** The folder file each of these messages is about, by message id (one that is not there, or names no file, is absent). */
export async function messageFileItems(messageIds: readonly string[]): Promise<Map<string, string>> {
  if (!messageIds.length) return new Map()
  const { data, error } = await chatDb.from('messages').select('id, file_item_id').in('id', [...messageIds])
  if (error) throw new Error(error.message)
  return new Map((data ?? []).flatMap(row => row.file_item_id ? [[row.id as string, row.file_item_id as string] as const] : []))
}
