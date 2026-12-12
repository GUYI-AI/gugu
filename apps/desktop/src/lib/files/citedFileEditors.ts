import { FILE_LINK_IN_TEXT, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { chatDb } from '../supabase'
import { replica } from '../replica'

type FileMakers = { created_by: string | null; updated_by: string | null }

/** File identity only: order, repeated citations, revision stamps and places do not change who made the file. */
export function citedGroupFileIds(citations: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const text of citations) for (const [href] of text.matchAll(FILE_LINK_IN_TEXT)) {
    const file = parseGroupFileLink(href)
    if (file) ids.add(file.itemId.toLowerCase())
  }
  return [...ids].sort()
}

/** Only reads editors. Membership and self-filtering belong to the current draft's delivery plan. */
export async function readCitedFileEditors(itemIds: readonly string[], actorId: string): Promise<string[]> {
  const editors = await Promise.all(itemIds.map(async (itemId) => {
    const item = await chatDb.rpc('workspace_get_as', { p_item_id: itemId, p_as_user_id: actorId }).select('created_by,updated_by').single<FileMakers>()
    if (item.error) throw item.error
    return [item.data.created_by, item.data.updated_by]
  }))
  return [...new Set(editors.flat().filter((id): id is string => !!id))]
}

export const composerCitedEditors = replica({
  name: 'composerCitedEditors', scope: 'account', keep: 0, refreshOnFocus: true, refreshJoinsRead: true,
  // Send joins this read; let its bounded REST transport fail instead of waiting for browser reconnection.
  networkMode: 'always',
  read: (owner: string, itemIds: readonly string[]) => readCitedFileEditors(itemIds, owner),
})
