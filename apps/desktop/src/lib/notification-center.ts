/**
 * The notification centre: everything the bell lists is one entry here, and the rules for entries live only here.
 *
 * Producers only say what happened (`upsertEntry`) and when it is over (`settleEntry`); none of them decides whether a
 * thing is read, counted, kept or shown again. The rules:
 * - In the bell: persistent cards once they leave the deck, agent sessions waiting on you or in error, password requests
 *   and new devices, and event toasts (the tiers `notices.tsx` logs as read: error, warning, destructive). Receipts of the
 *   person's own action (success, info, untiered) and finished agents (#1752) are not entries.
 * - Read: the person saw it (closed it with ✕, opened its row, used its button), or it was an event toast. Only
 *   「以后再说」 keeps a card unread. An agent session still going is read as its host says: a wait is unread until it is
 *   over, an error until it is seen there.
 * - Handled: the thing is over (answered, recovered, resolved, taken back by its producer). The entry stays as history, read,
 *   with its outcome when there is one: a card its producer took back has none, since that says only that it no longer holds.
 *   It never vanishes on its own.
 * - The bell's count is the number of unread entries. Nothing else is added to it.
 * - Closed stays closed: a card the person read and that comes again in the same state (same key; same title unless the
 *   title is a function, whose words follow the language) is not put back on the deck.
 * - History (what is over, and events): per account, on this device only (read state does not sync across devices); 7 days
 *   or the latest 100. What is still true is not history and is kept, however old: a card the person closed that still
 *   holds is what keeps it closed.
 */
export type NotificationKind = 'agent' | 'password' | 'card' | 'event'
export type NotificationTone = 'needs_user' | 'error' | 'handled' | 'info'

export interface NotificationEntry {
  key: string
  kind: NotificationKind
  title: string
  /** The second line: what happened, in this surface's words. */
  detail?: string
  /** When it happened (ms; 0 = not known, drawn without a time). Set once, when the entry is first written. */
  at: number
  read: boolean
  /** Over: the outcome, drawn in place of `detail`. */
  handled?: { outcome: string; at: number }
  tone?: NotificationTone
  /** A card's or event's tier: its icon, as on the deck. */
  tier?: 'error' | 'warning' | 'success' | 'info'
  /** An agent session's row opens that session, from history too. */
  agent?: { userId?: string; deviceId: string; sessionId: string }
  /** Carried over from an older build's «closed» flag: no words are known, so it is matched by key alone. */
  keyedOnly?: boolean
  /** The language a card's function title was read in: words read in another language are not compared. */
  lang?: string
}

const HISTORY_MS = 7 * 24 * 60 * 60 * 1000
const HISTORY_MAX = 100
const STORAGE_PREFIX = 'gugu.notifications.v1:'
/** Before this centre: the cards put in the bell this window (#4800 stores `{ title, read }`, older builds the title). */
const LEGACY_DEFERRED = 'gugu.notice.deferred'
/** Before this centre: the import offer remembered on its own, forever, that it was closed (and the Codex re-login card). */
const LEGACY_IMPORT = 'gugu.firstInstallImport.v1'

interface CentreState {
  account: string | null
  entries: NotificationEntry[]
  listeners: Set<() => void>
}

// One centre per window, shared by the main app and the session page bundles (the same reason the persistent notices
// live on globalThis).
const CENTRE = Symbol.for('gugu.notification.centre')
function centre(): CentreState {
  const holder = globalThis as { [CENTRE]?: CentreState }
  holder[CENTRE] ??= { account: null, entries: [], listeners: new Set() }
  return holder[CENTRE]
}

/**
 * History is what is over (handled) and events. Everything else is still true — a session still waiting or in error, a
 * request still asked, a card the person closed that still holds (what keeps it off the deck) — and age does not end it.
 */
const isHistory = (entry: NotificationEntry) => !!entry.handled || entry.kind === 'event'

/** What is unread or still true is never cut; read history keeps 7 days and the latest 100. */
function prune(entries: NotificationEntry[], now = Date.now()): NotificationEntry[] {
  const kept = entries.filter(entry => !entry.read || !isHistory(entry))
  const history = entries.filter(entry => entry.read && isHistory(entry) && historyKeeps(entry.handled?.at ?? entry.at, now))
    .sort((a, b) => (b.handled?.at ?? b.at) - (a.handled?.at ?? a.at))
    .slice(0, HISTORY_MAX)
  return [...kept, ...history]
}

/** Whether history from this time is still kept (an older outcome is not written at all: it would be cut at once). */
export function historyKeeps(at: number, now = Date.now()): boolean {
  return now - at <= HISTORY_MS
}

let batchDepth = 0
let batchDirty = false
/** Writes made inside `fn` reach the bell as one change (a pass over a thousand sessions is one render, not a thousand). */
export function batchEntries(fn: () => void): void {
  batchDepth++
  try { fn() } finally {
    batchDepth--
    if (batchDepth === 0 && batchDirty) { batchDirty = false; publish(centre().entries) }
  }
}
function commit(entries: NotificationEntry[]): void {
  if (batchDepth > 0) { centre().entries = entries; batchDirty = true; return }
  publish(entries)
}

function publish(entries: NotificationEntry[]): void {
  const state = centre()
  state.entries = prune(entries)
  if (state.account) {
    try { localStorage.setItem(STORAGE_PREFIX + state.account, JSON.stringify(state.entries)) } catch { /* The window keeps them. */ }
  }
  for (const listener of state.listeners) listener()
}

function readStored(account: string): NotificationEntry[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_PREFIX + account) ?? '[]') as NotificationEntry[] } catch { return [] }
}

/**
 * What the builds before this centre kept on their own becomes entries of this account. The window's deferred record is
 * read once and removed. The two «closed forever» flags in localStorage are copied, not removed: another account on this
 * device reads them too, and they are inert now (nothing writes or reads them besides this). Remove this with them.
 */
function migrated(account: string, now: number): NotificationEntry[] {
  const out: NotificationEntry[] = []
  try {
    const deferred = JSON.parse(sessionStorage.getItem(LEGACY_DEFERRED) ?? '{}') as Record<string, string | { title: string; read: boolean }>
    for (const [key, value] of Object.entries(deferred)) {
      const title = typeof value === 'string' ? value : value.title
      out.push({ key: cardKey(key), kind: 'card', title, at: now, read: typeof value === 'string' ? false : value.read })
    }
    sessionStorage.removeItem(LEGACY_DEFERRED)
  } catch { /* Nothing to carry over. */ }
  const closed = (noticeKey: string) => out.push({ key: cardKey(noticeKey), kind: 'card', title: '', at: now, read: true, keyedOnly: true })
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key) continue
      if (key.startsWith('gugu.codexUpgradeRelogin:')) closed(key)
      // The import offer's flags: this account's, and the oldest one, which held for the local offer of every account.
      else if (key === LEGACY_IMPORT) closed(`${LEGACY_IMPORT}:${encodeURIComponent(account)}:local`)
      else if (key.startsWith(`${LEGACY_IMPORT}:${encodeURIComponent(account)}:`)) closed(key)
    }
  } catch { /* Nothing to carry over. */ }
  return out
}

/** The signed-in account whose history the bell shows (null: signed out). Entries written before sign-in are kept. */
export function setNotificationAccount(account: string | null): void {
  const state = centre()
  if (state.account === account) return
  const now = Date.now()
  const loose = state.account ? [] : state.entries
  state.account = account
  if (!account) { publish([]); return }
  const stored = readStored(account)
  const byKey = new Map(stored.map(entry => [entry.key, entry]))
  // Carried over only where the account has no entry of its own yet: what it holds is newer.
  for (const entry of migrated(account, now)) if (!byKey.has(entry.key)) byKey.set(entry.key, entry)
  for (const entry of loose) byKey.set(entry.key, { ...byKey.get(entry.key), ...entry })
  publish([...byKey.values()])
}

export const cardKey = (noticeKey: string) => `card:${noticeKey}`

export function readEntries(): readonly NotificationEntry[] {
  return centre().entries
}

export function subscribeEntries(listener: () => void): () => void {
  const { listeners } = centre()
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function unreadCount(entries: readonly NotificationEntry[] = readEntries()): number {
  return entries.filter(entry => !entry.read).length
}

export function entryOf(key: string): NotificationEntry | undefined {
  return centre().entries.find(entry => entry.key === key)
}

/**
 * What happened, written by its producer. A new entry takes `at` now; an existing one keeps its time and, unless `read`
 * is given, its read state. A new state of a handled entry (it comes back) starts over: unread, not handled.
 */
export function upsertEntry(entry: Omit<NotificationEntry, 'at' | 'read'> & { read?: boolean; at?: number }): void {
  const { entries } = centre()
  const current = entries.find(item => item.key === entry.key)
  const reopened = !!current?.handled && !entry.handled
  const next: NotificationEntry = {
    ...current, ...entry,
    at: reopened ? Date.now() : current?.at ?? entry.at ?? Date.now(),
    read: entry.read ?? (reopened ? false : current?.read ?? false),
    handled: entry.handled ?? (reopened ? undefined : current?.handled),
  }
  if (current && JSON.stringify(current) === JSON.stringify(next)) return
  commit(current ? entries.map(item => item === current ? next : item) : [...entries, next])
}

/** It is over: kept as history with its outcome, read. A later, different outcome replaces the earlier one (an answer's own
 * words arrive after the bare "handled"); the same outcome again changes nothing. */
export function settleEntry(key: string, outcome: string, at = Date.now()): void {
  const { entries } = centre()
  const current = entries.find(item => item.key === key)
  if (!current || current.handled?.outcome === outcome) return
  commit(entries.map(item => item === current ? { ...item, read: true, handled: { outcome, at } } : item))
}

/** No longer a bell entry at all (a card that moved back onto the deck). */
export function dropEntry(key: string): void {
  const { entries } = centre()
  if (entries.some(item => item.key === key)) commit(entries.filter(item => item.key !== key))
}

export function markEntryRead(key: string): void {
  const { entries } = centre()
  if (!entries.some(item => item.key === key && !item.read)) return
  commit(entries.map(item => item.key === key ? { ...item, read: true } : item))
}

export function markAllEntriesRead(): void {
  const { entries } = centre()
  if (!entries.some(item => !item.read)) return
  commit(entries.map(item => item.read ? item : { ...item, read: true }))
}
