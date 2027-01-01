import { userIdFromSupabaseAccessToken } from '@gugu/core'
import { coreLogger } from '@gugu/core/log'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { ContentMenuEntry } from '@shared/content-context-menu'
import type { ChatFileActions, FileChoice } from '../../../../../shared/chat-file-actions'
import type { LocalFileAction, LocalFileOption } from '../../../../chatFileActions'
import { currentAccountAccessToken } from './account-token'

let actions: ChatFileActions | undefined
let localActions: ((path: string) => Promise<LocalFileOption[]>) | undefined
let recordSave: ((path: string) => Promise<void>) | undefined
export function setFolderFileActions(run: ChatFileActions, local: (path: string) => Promise<LocalFileOption[]>, saved: (path: string) => Promise<void>): void {
  actions = run
  localActions = local
  recordSave = saved
}

/** A file the person just saved is on this computer: every menu's Show in Finder knows it. No file host: nothing to tell. */
export async function rememberSavedFile(path: string): Promise<void> {
  // The file is saved whether or not it can be recorded.
  await recordSave?.(path).catch((error: unknown) => coreLogger('open-file').warn({ error }, 'Cannot record a saved file'))
}

/**
 * @@@one-open-in - Where a file opens outside gugu is the host's, for every file menu: a chat's message, its preview and an
 * App's file row all show these rows, and the host runs the pick (an App never names a program for a file). `target` is a
 * chat file's link, or `local`: a working copy's file on this computer, already resolved and read-checked for the page.
 */
export async function folderFileActions(target: { link: string } | { local: string }, scope: number): Promise<ContentMenuEntry[]> {
  if ('local' in target) {
    const rows = await required(localActions)(target.local)
    // Ids are unique across levels: a pick is found by id at any depth (`findContentMenuItem`).
    const leaf = (kind: string) => ({ label, icon, run }: LocalFileAction, index: number): ContentMenuEntry => ({
      id: `file:${kind}${index}`, label, ...(icon ? { image: icon } : {}), click: run,
    })
    return rows.map((row, i) => 'choices' in row ? { id: 'file:programs', label: row.label, items: row.choices.map(leaf('open')) } : leaf('local')(row, i))
  }
  const link = parseGroupFileLink(target.link), run = required(actions)
  if (!link) return []
  const token = await currentAccountAccessToken()
  const accountId = token && userIdFromSupabaseAccessToken(token)
  if (!accountId) throw new Error('Not signed in')
  const context = { ref: { item_id: link.itemId }, actor: { accountId, actorId: accountId } }
  const rows = await run(context)
  const leaf = ({ label, icon, pick }: FileChoice, index: number): ContentMenuEntry => ({
    id: 'file:' + pick.action + index, label, ...(icon ? { image: icon } : {}), click: async () => { await run(context, pick, scope) },
  })
  return rows.map((row, i) => 'choices' in row
    ? { id: 'file:programs', label: row.label, items: row.choices.map(leaf) }
    : leaf(row, i))
}

function required<T>(value: T | undefined): T {
  if (!value) throw new Error('The desktop file host is not installed')
  return value
}

// A single file has one primary action, and its programs join the App's 打开方式. The App's own Download goes only where
// the host saves the file itself (a chat file: Download or Save As); a working copy's file keeps the App's.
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
  const saves = desktop.some(item => item.type !== 'separator' && /^file:(download|saveAs)/.test(item.id))
  return [...items.slice(0, open), primary, menu, ...other, ...items.slice(open + 1)]
    .filter(item => !saves || item.type === 'separator' || item.id !== 'app:download')
}
