import { useCallback, useRef } from 'react'
import { comparer, reaction } from 'mobx'
import { viewStateCache } from '../../session/renderer/lib/stores/view-state-cache'
import { useSelect } from '../selectStore'
import { rendererLogger } from '../log'
import { replicaAccount } from '../replica'
import { migrateLegacyLayout } from './workspace-migration'

/**
 * @@@workspace - the workspace layout: what is laid out where, as the person left it (Obsidian's workspace.json). One
 * document per account on this device, and the one way layout is read and written: no other store keeps layout.
 *
 * - Shape: `shell` (navigation, sidebar, screen, windows), `placement` (apps, tabs, participant panes), `ui` (pane widths,
 *   folds, a preview's zoom: the interface's own settings, each by name), `modules` (the machine a module looks at), and one
 *   node per chat, session and project (`chats/<id>`, `sessions/<id>`, `projects/<id>`).
 * - Stored as one view-state entry per node (`workspace:<account>/<node>`): changing one chat rewrites that chat's node,
 *   not the document. Every node is read before the account is drawn, with the rest of the view state.
 * - Never evicted by size or count: layout is not a cache. A node goes when what it describes goes (`forgetWorkspace`: a
 *   chat left or deleted, a session deleted for good, a project removed). An archived session keeps its node: it can be
 *   restored. A node over NODE_WARN_BYTES is said once and kept.
 * - Carried with the account: splitting or merging account data takes the account's own `workspace:<account>/` rows,
 *   a session's node with the session (copy-account-database).
 * - Drafts, recent lists, hidden rows and the like are history, not layout: they stay capped in the view-state table.
 */
export type WorkspaceNode = 'shell' | 'placement' | 'ui' | 'modules' | ['chats' | 'sessions' | 'projects', string]
type Fields = Record<string, unknown>

const NODE_WARN_BYTES = 64 * 1024
const log = rendererLogger('workspace')
const said = new Set<string>()

const nodeName = (node: WorkspaceNode) => (typeof node === 'string' ? node : `${node[0]}/${node[1]}`)
/** The account whose document is read and written: the one the replica follows. None known (signed out): memory only. */
const accountNow = () => replicaAccount().id ?? null
const keyOf = (node: WorkspaceNode, account: string | null) => `workspace:${account ?? '@nobody'}/${nodeName(node)}`
export const workspacePrefix = (account: string) => `workspace:${account}/`

/** One field of a node; undefined = never written (the reader's default). */
export function readWorkspace<T>(node: WorkspaceNode, field: string, account: string | null = accountNow()): T | undefined {
  const fields = viewStateCache.read(keyOf(node, account), account !== null) as Fields | undefined
  return fields?.[field] as T | undefined
}

/** Set one field of a node (undefined takes it out; a node left with no field goes). */
export function writeWorkspace<T>(node: WorkspaceNode, field: string, value: T | undefined, account: string | null = accountNow()): void {
  const key = keyOf(node, account)
  if (gone.has(key)) return
  const persist = account !== null
  const before = (viewStateCache.read(key, persist) as Fields | undefined) ?? {}
  if (Object.is(before[field], value)) return
  const { [field]: _old, ...rest } = before
  const next: Fields = value === undefined ? rest : { ...rest, [field]: value }
  const empty = Object.keys(next).length === 0
  if (!empty) {
    const bytes = key.length + JSON.stringify(next).length
    if (bytes > NODE_WARN_BYTES && !said.has(key)) {
      said.add(key)
      log.error({ node: nodeName(node), bytes }, 'workspace node is unusually large; kept whole (layout is never evicted)')
    }
  }
  viewStateCache.write(key, empty ? undefined : next, persist)
}

/** A field as React state; setting it back to `initial` keeps no entry. */
export function useWorkspace<T>(node: WorkspaceNode, field: string, initial: T): [T, (value: T) => void] {
  const name = nodeName(node)
  const stored = useSelect(viewStateCache.changes, () => readWorkspace<T>(node, field), Object.is)
  const initialRef = useRef(initial)
  initialRef.current = initial
  const set = useCallback((value: T) => {
    writeWorkspace(node, field, Object.is(value, initialRef.current) ? undefined : value)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the node is named by its string
  }, [name, field])
  return [stored === undefined ? initial : stored, set]
}

/** One setting of the interface itself (a pane's width, a fold, a preview's zoom), by name: the `ui` node. */
export const readInterface = <T>(name: string): T | undefined => readWorkspace<T>('ui', name)
export const writeInterface = <T>(name: string, value: T | undefined): void => writeWorkspace('ui', name, value)
export const useInterface = <T>(name: string, initial: T): [T, (value: T) => void] => useWorkspace('ui', name, initial)

/**
 * Keep a MobX value in a field: written whenever it changes structurally, never at once (register after restoring, so
 * the restored value is not written back). Returns the disposer; the field stays, it is what comes back next time. It is
 * the account's it was registered under: once another is shown, nothing more is written.
 */
export function keepInWorkspace(node: WorkspaceNode, field: string, get: () => unknown): () => void {
  const account = accountNow()
  return reaction(get, (value) => { if (account === null || account === accountNow()) writeWorkspace(node, field, value) }, { equals: comparer.structural, fireImmediately: false })
}

// Nodes whose chat, session or project is gone, by account (their keys): they take no writes (a view unmounting after the
// forget would otherwise save once more on its way out) until it is shown again (`workspaceNodeBack`). Emptied when
// another account signs in.
const gone = new Set<string>()

/** What a node describes is gone (a chat left or deleted, a session deleted, a project removed): its layout goes. */
export function forgetWorkspace(node: Exclude<WorkspaceNode, string>): void {
  const account = accountNow()
  const key = keyOf(node, account)
  gone.add(key)
  viewStateCache.write(key, undefined, account !== null)
}

/** A forgotten chat, session or project is shown again (joined again, say): its node takes writes again. */
export function workspaceNodeBack(node: Exclude<WorkspaceNode, string>): void {
  gone.delete(keyOf(node, accountNow()))
}

// The layout stored before the workspace (the snapshot keys, the view-state table's layout panels, the interface
// settings) moves in once, into the account it belongs to; with no account known yet, it waits for the first one.
function takeLegacy(account: string | null): void {
  if (!account) return
  const legacy = viewStateCache.takeLegacyLayout()
  if (!legacy.size) return
  const { moved, stuck } = migrateLegacyLayout(legacy, account, (node, field, value, owner) => writeWorkspace(node, field, value, owner))
  for (const key of moved) viewStateCache.dropLegacy(key)
  for (const { key, reason } of stuck) log.error({ key, reason }, 'old layout entry could not move into the workspace; left as it was')
  if (moved.length || stuck.length) log.info({ moved: moved.length, stuck: stuck.length }, 'old layout moved into the workspace')
}
if (viewStateCache.holds(accountNow())) takeLegacy(accountNow())
// Another person's document is here (or the first account's of a start): readers select by the account, so they are told
// the document changed.
viewStateCache.onAccount((account) => {
  gone.clear()
  takeLegacy(account)
  viewStateCache.changes.set(viewStateCache.changes.get() + 1)
})
