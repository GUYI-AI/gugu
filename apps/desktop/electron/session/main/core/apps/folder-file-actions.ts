import { userIdFromSupabaseAccessToken } from '@gugu/core'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { ContentMenuEntry } from '@shared/content-context-menu'
import type { ChatFileActions, FileChoice } from '../../../../../shared/chat-file-actions'
import { currentAccountAccessToken } from './account-token'

let actions: ChatFileActions | undefined
export function setFolderFileActions(run: ChatFileActions): void { actions = run }

/** The host owns the picks. A page names only an entry which pageFile already resolved for its own chat. */
export async function folderFileActions(target: string, scope: number): Promise<ContentMenuEntry[]> {
  const link = parseGroupFileLink(target), run = actions
  if (!link || !run) return []
  const token = await currentAccountAccessToken()
  const accountId = token && userIdFromSupabaseAccessToken(token)
  if (!accountId) throw new Error('Not signed in')
  const context = { ref: { item_id: link.itemId }, actor: { accountId, actorId: accountId } }
  const rows = await run(context)
  const leaf = ({ label, pick }: FileChoice, index: number): ContentMenuEntry => ({
    id: 'file:' + pick.action + index, label, click: async () => { await run(context, pick, scope) },
  })
  return rows.map((row, i) => 'choices' in row
    ? { id: 'file:programs', label: row.label, items: row.choices.map(leaf) }
    : leaf(row, i))
}

// A single file has one primary action. Leave the App's own download intact when the host cannot serve it.
export function addFolderFileActions(items: ContentMenuEntry[], desktop: ContentMenuEntry[]): ContentMenuEntry[] {
  const open = items.findIndex(item => item.type !== 'separator' && item.id === 'app:open-in')
  if (!desktop.length || open < 0) return items
  const nested = items[open]!
  if (nested.type === 'separator' || !nested.items) return items
  const programs = desktop.find(item => item.type !== 'separator' && item.id === 'file:programs')
  const more = programs?.type !== 'separator' ? programs?.items : undefined
  const menu = more?.length ? { ...nested, items: [...nested.items, { type: 'separator' as const }, ...more] } : nested
  const [primary, ...other] = desktop.filter(item => item !== programs)
  if (!primary) return items
  return [...items.slice(0, open), primary, menu, ...other, ...items.slice(open + 1)]
    .filter(item => item.type === 'separator' || item.id !== 'app:download')
}
