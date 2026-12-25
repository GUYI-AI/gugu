import { useCallback, useRef } from 'react'
import { viewStateCache } from '../../session/renderer/lib/stores/view-state-cache'
import { useSelect } from '../selectStore'
import { rendererLogger } from '../log'
import { replicaAccount } from '../replica'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
import { forgetWorkspace, workspaceNodeBack, writeWorkspace } from '../workspace/workspace'

/**
 * @@@view-state-table - view state (③ in the client state model) keyed by (account, conversation, panel): a panel's search
 * words, what is expanded, an edit not saved yet. A component reads and writes its panel's entry here instead of keeping it
 * in its own state, so switching away, a remount or a new React key no longer loses it.
 *
 * Stored in the view-state cache, which has every entry before the account is drawn (desktop: the account's session
 * database; web and phone: localStorage). Each panel kind has caps (view-state-models.ts). A panel marked `persist: false` stays in
 * memory only: a settings dialog's unsaved edit is gone after a restart, by design. View state has no `unknown`: nothing
 * written yet is the panel's initial value. The account's in-memory entries leave when it signs out; a conversation left
 * or deleted takes its entries with it (forgetConversation).
 *
 * `account` defaults to the account the replica follows (replicaAccount: the last one signed in from the first frame,
 * then the published session, held through a session that is merely absent). A store that already holds its account
 * (the drafts, per render) names it, so it never reads another account's entry in the render where the account changes.
 */
export type ViewPanel = { conversation: string; panel: string; persist?: boolean; account?: string }


// In-memory entries leave with their account, under the replica's rule: a real sign-out or another person signing in.
let memoryOwner = getRendererSession()?.user?.id ?? replicaAccount().id
observeRendererSession(({ event, session }) => {
  const next = session?.user?.id ?? null
  if (next ? next === memoryOwner : event !== 'SIGNED_OUT') return
  if (memoryOwner) viewStateCache.forgetMemory(prefixOf(memoryOwner))
  memoryOwner = next
})

/**
 * Called with the account each time another one's entries are here (another person signed in, or the first account of a
 * start): what is kept per account is read again by its owner.
 */
export function onViewStateAccount(listener: (account: string | null) => void): () => void {
  return viewStateCache.onAccount(listener)
}

/** Whether this account's entries are here: until then an entry reads as never written, and a write is not kept. */
export function viewStateHeld(account: string | null): boolean {
  return viewStateCache.holds(account)
}

export function useViewStateHeld(account: string | null): boolean {
  return useSelect(viewStateCache.changes, () => viewStateCache.holds(account))
}

const log = rendererLogger('view-state')
const prefixOf = (owner: string) => `view:${owner}/`
const keyOf = ({ conversation, panel, account: owner }: ViewPanel) => `${prefixOf(owner ?? replicaAccount().id ?? '')}${conversation}/${panel}`

/** Read the entry of a panel (outside React: tests, actions). */
export function readViewState<T extends object>(panel: ViewPanel): Partial<T> {
  return (viewStateCache.read(keyOf(panel), panel.persist !== false) as Partial<T> | undefined) ?? {}
}

/** Change fields of a panel's entry; a field set to undefined goes back to the panel's initial value. */
export function writeViewState<T extends object>(panel: ViewPanel, patch: Partial<T>): void {
  if (left.has(panel.conversation)) return
  const next: Record<string, unknown> = { ...readViewState<T>(panel), ...patch }
  for (const field of Object.keys(next)) if (next[field] === undefined) delete next[field]
  viewStateCache.write(keyOf(panel), Object.keys(next).length ? next : undefined, panel.persist !== false)
}

/** A panel's view state: its stored fields over `initial`, and a writer. */
export function useViewState<T extends object>(panel: ViewPanel, initial: T): [T, (patch: Partial<T>) => void] {
  const { conversation, panel: name, persist, account } = panel
  const stored = useSelect(viewStateCache.changes, () => readViewState<T>({ conversation, panel: name, persist, account }))
  // A field written back to its initial value is dropped, so a panel left as it started keeps no entry (nothing piles up per chat).
  const initialRef = useRef(initial)
  initialRef.current = initial
  const write = useCallback((patch: Partial<T>) => {
    const next = Object.fromEntries(Object.entries(patch).map(([field, value]) => [field, Object.is(value, (initialRef.current as Record<string, unknown>)[field]) ? undefined : value]))
    writeViewState<T>({ conversation, panel: name, persist, account }, next as Partial<T>)
  }, [conversation, name, persist, account])
  return [{ ...initial, ...stored }, write]
}

/** Drop a panel's entry (an edit saved). */
export function clearViewState(panel: ViewPanel): void {
  viewStateCache.write(keyOf(panel), undefined, panel.persist !== false)
}

/** Every stored entry of one panel kind for an account, by conversation, oldest write first (all the drafts). */
export function readPanelEntries<T extends object>(panel: string, owner: string): Array<[conversation: string, entry: Partial<T>]> {
  const prefix = prefixOf(owner), suffix = `/${panel}`
  return viewStateCache.keys(prefix).filter((key) => key.endsWith(suffix))
    .map((key) => [key.slice(prefix.length, -suffix.length), viewStateCache.read(key) as Partial<T>])
}

// A conversation is live, or left: forgetConversation makes it left, and a viewport showing it again (joined again, say)
// makes it live. A left conversation takes no writes — its panels unmount after it is forgotten and would otherwise save
// once more on the way out (where it was read to).
const left = new Set<string>()

/** A viewport shows this conversation: it takes writes again. */
export function showConversation(conversation: string): void {
  left.delete(conversation)
  workspaceNodeBack(['chats', conversation])
}

/** A conversation left or deleted: its panels' entries and its workspace layout go, and it takes no writes until shown again. */
export function forgetConversation(conversation: string): void {
  left.add(conversation)
  const account = replicaAccount().id
  if (account) viewStateCache.forget(`${prefixOf(account)}${conversation}/`)
  forgetWorkspace(['chats', conversation])
}

/**
 * View state kept in localStorage before the table (each key read by `move`, which writes it here): moved over once, when
 * the owning module loads and the table has its entries, then every matching key goes. A value `move` cannot read is
 * reported and left in place.
 */
export function takeLegacyLocalStorage(match: (key: string) => boolean, move: (key: string, raw: string) => void): void {
  viewStateCache.whenHeld(() => moveLocalStorage(match, move))
}

function moveLocalStorage(match: (key: string) => boolean, move: (key: string, raw: string) => void): void {
  if (typeof localStorage === 'undefined') return
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key): key is string => !!key && match(key))
  for (const key of keys) {
    try {
      move(key, localStorage.getItem(key) ?? '')
      localStorage.removeItem(key)
    } catch (error) {
      log.error({ key, error: String(error) }, 'old stored view state is malformed; left in place, not moved')
    }
  }
}

/** Moves one old localStorage value into an interface setting of the workspace (`ui`), parsed by `parse` (undefined =
 * nothing worth keeping), once an account is known: the workspace is the account's. */
export function takeLegacyInterface<T>(legacyKey: string, name: string, parse: (raw: string) => T | undefined): void {
  takeLegacyLocalStorageForAccount((key) => key === legacyKey, (_, raw, account) => writeWorkspace('ui', name, parse(raw), account))
}

/**
 * Like takeLegacyLocalStorage, for values that belong to an account but were stored without one: moved into the account
 * the table keys by. A start that knows no account yet (signed out, or an older version that kept no last-account
 * pointer) moves nothing and keeps the old keys; they move when the first account is published.
 */
export function takeLegacyLocalStorageForAccount(match: (key: string) => boolean, move: (key: string, raw: string, account: string) => void): void {
  const run = (account: string) => moveLocalStorage(match, (key, raw) => move(key, raw, account))
  const account = replicaAccount().id
  if (account && viewStateCache.holds(account)) return run(account)
  const stop = onViewStateAccount((next) => {
    if (!next) return
    stop()
    run(next)
  })
}
