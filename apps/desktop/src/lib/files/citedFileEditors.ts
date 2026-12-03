import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { FILE_LINK_IN_TEXT, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { rendererLogger } from '../log'
import { chatDb } from '../supabase'

/**
 * Who a group message that cites chat files and names no one goes to: the members, other than the sender, who made those
 * files. Every way such a message is sent asks this — the composer, its comments on files included.
 */
export async function citeRecipientIds(chatId: string, text: string, senderId: string, memberIds: readonly string[]): Promise<string[]> {
  try {
    const itemIds = new Set([...text.matchAll(FILE_LINK_IN_TEXT)].flatMap(([href]) => parseGroupFileLink(href)?.itemId ?? []))
    const editors = await Promise.all([...itemIds].map(async (itemId) => {
      /** Everyone who made the chat files a message cites: each file's creator, last editor and the authors of its kept versions. */
      const itemRead = chatDb.rpc('workspace_get_as', { p_item_id: itemId, p_as_user_id: senderId })
        .select('created_by,updated_by').single<{ created_by: string | null; updated_by: string | null }>()
      const versionsRead: PromiseLike<PostgrestSingleResponse<Array<{ made_by: string | null }> | null>> =
        chatDb.rpc('workspace_versions_as', { p_item_id: itemId, p_as_user_id: senderId })
      const [item, versions] = await Promise.all([itemRead, versionsRead])
      if (item.error) throw item.error
      if (versions.error) throw versions.error
      return [item.data.created_by, item.data.updated_by, ...(versions.data ?? []).map(version => version.made_by)]
    }))
    return [...new Set(editors.flat().filter((id): id is string => !!id && id !== senderId && memberIds.includes(id)))]
  } catch (error) {
    rendererLogger('chat/send').error({ chatId, error: String(error) }, 'cited file editors unreadable')
    return []
  }
}
