import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { FILE_LINK_IN_TEXT, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { rendererLogger } from '../log'
import { chatDb } from '../supabase'

/** Everyone who made the chat files a message cites: each file's creator, last editor and the authors of its kept versions. */
async function citedFileEditorIds(text: string, actorId: string): Promise<string[]> {
  const itemIds = new Set([...text.matchAll(FILE_LINK_IN_TEXT)].flatMap(([href]) => parseGroupFileLink(href)?.itemId ?? []))
  const editors = await Promise.all([...itemIds].map(async (itemId) => {
    const [item, versions]: [
      PostgrestSingleResponse<{ created_by: string | null; updated_by: string | null }>,
      PostgrestSingleResponse<Array<{ made_by: string | null }>>,
    ] = await Promise.all([
      chatDb.rpc('workspace_get_as', { p_item_id: itemId, p_as_user_id: actorId }).select('created_by,updated_by').single<{ created_by: string | null; updated_by: string | null }>(),
      chatDb.rpc('workspace_versions_as', { p_item_id: itemId, p_as_user_id: actorId }),
    ])
    if (item.error) throw item.error
    if (versions.error) throw versions.error
    return [item.data.created_by, item.data.updated_by, ...(versions.data ?? []).map((version: { made_by: string | null }) => version.made_by)]
  }))
  return [...new Set(editors.flat().filter((id): id is string => !!id))]
}

/**
 * Who a group message that cites chat files and names no one goes to: the members, other than the sender, who made those
 * files. Every way such a message is sent asks this — the composer, its comments on files included.
 */
export async function citeRecipientIds(chatId: string, text: string, senderId: string, memberIds: readonly string[]): Promise<string[]> {
  const editors = await citedFileEditorIds(text, senderId).catch((error: unknown) => {
    rendererLogger('chat/send').error({ chatId, error: String(error) }, 'cited file editors unreadable')
    return []
  })
  return editors.filter((id) => id !== senderId && memberIds.includes(id))
}
