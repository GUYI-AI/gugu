import type { WorkspaceNode } from './workspace'

/**
 * The layout as it was stored before the workspace (workspace.ts), and where each entry goes in it. Pure: the caller
 * writes and drops. An entry under an account (`view:<account>/…`) goes to that account; one stored for the device or
 * with no account (the snapshot keys, `@device` interface settings) goes to the account the start follows: since data
 * is split per account (copy-account-database), what this database holds is that account's.
 */
type Write = (node: WorkspaceNode, field: string, value: unknown, account: string) => void

// Interface entries that are history, not layout: they stay in the view-state table under their own models.
const NOT_LAYOUT_UI = /^ui:(?:last-live-effort|picked-effort|keyboard-regions-update)$/

const LEGACY: Array<[RegExp, (match: RegExpExecArray, value: unknown, account: string) => [WorkspaceNode, string, unknown, string] | string]> = [
  [/^navigation$/, (_, value, account) => ['shell', 'navigation', value, account]],
  [/^sidebar$/, (_, value, account) => ['shell', 'sidebar', value, account]],
  [/^projectRoot:([^:]+)$/, ([, id], value, account) => [['projects', id!], 'view', value, account]],
  [/^session:([^:]+)$/, ([, id], value, account) => [['sessions', id!], 'view', value, account]],
  [/^session:([^:]+):tabs$/, ([, id], value, account) => [['sessions', id!], 'tabs', value, account]],
  [/^chat:(.+):tabs$/, ([, id], value, account) => [['chats', id!], 'tabs', value, account]],
  [/^view:([^/]*)\/\/screen$/, ([, owner], value, account) => ['shell', 'screen', (value as { snapshot?: unknown })?.snapshot, ownerOf(owner!, account)]],
  [/^view:([^/]*)\/\/app-placement$/, ([, owner], value, account) => ['placement', 'app', value, ownerOf(owner!, account)]],
  [/^view:([^/]*)\/\/participant-panes$/, ([, owner], value, account) => ['placement', 'participants', value, ownerOf(owner!, account)]],
  [/^view:([^/]*)\/([^/]+)\/(reading:.+)$/, ([, owner, chat, field], value, account) => [['chats', chat!], field!, value, ownerOf(owner!, account)]],
  [/^view:([^/]*)\/([^/]+)\/members$/, ([, owner, chat], value, account) => [['chats', chat!], 'members', value, ownerOf(owner!, account)]],
  [/^view:([^/]*)\/([^/]*)\/ui:(.+)$/, ([key, owner, conversation, name], value, account) =>
    conversation ? `an interface setting of a conversation (${conversation}) has no place in the workspace: ${key}`
      : ['ui', name!, (value as { value?: unknown })?.value, ownerOf(owner!, account)]],
]

const ownerOf = (owner: string, account: string) => (owner === '' || owner === '@device' ? account : owner)

/** Whether a stored view-state key is layout from before the workspace (held for the move, not loaded, not dropped). */
export function isLegacyLayoutKey(key: string): boolean {
  if (/^view:[^/]*\/[^/]*\/ui:/.test(key)) return !NOT_LAYOUT_UI.test(key.slice(key.indexOf('/ui:') + 1))
  return LEGACY.some(([match]) => match.test(key))
}

export function migrateLegacyLayout(legacy: ReadonlyMap<string, unknown>, account: string, write: Write): { moved: string[]; stuck: Array<{ key: string; reason: string }> } {
  const moved: string[] = []
  const stuck: Array<{ key: string; reason: string }> = []
  for (const [key, value] of legacy) {
    const rule = LEGACY.find(([match]) => match.test(key))
    const placed = rule?.[1](rule[0].exec(key)!, value, account) ?? `no workspace place for ${key}`
    if (typeof placed === 'string') { stuck.push({ key, reason: placed }); continue }
    const [node, field, moving, owner] = placed
    if (moving === undefined) { stuck.push({ key, reason: 'the stored value has no field this place reads' }); continue }
    write(node, field, moving, owner)
    moved.push(key)
  }
  return { moved, stuck }
}
