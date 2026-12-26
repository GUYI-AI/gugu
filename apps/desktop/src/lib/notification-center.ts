/**
 * The notification centre: everything the bell lists is one entry here, and the rules for entries live only here.
 *
 * An entry is one thing that happened, written once by its producer (`addEntry`) and never changed after: a later state
 * of the same thing is a new entry under its own key. The rules:
 * - In the bell: a card put off the deck, each failure or wait of an agent (its host's journal, needsYou/agentEventFeed.ts),
 *   new devices asking for the passwords, what 「新的请求」 holds for you to decide (friend requests, group invitations, join
 *   requests to groups you manage), the requests of an organization the account belongs to, and event toasts (the tiers `notices.tsx` logs as read: error, warning, destructive).
 *   Receipts of the person's own action (success, info, untiered) and finished agents (#1752) are not entries.
 * - Read is the only thing that changes, and only from unread to read: the person saw it (opened its row, used its button,
 *   closed its card), it was born read (an event toast, a ✕-closed card, an agent event the host wrote as seen or that
 *   happened before this bell met that host), or its host says that very occurrence was seen or is over.
 * - The bell's count is the number of unread entries. Nothing else is added to it.
 * - Per account, on this device only (read state does not sync across devices); 7 days, and of the read the latest 100.
 * - The one removal: a request its source (「新的请求」, the organization) can no longer read is not drawn (the permission
 *   rule outranks the history).
 */

type NotificationKind = 'agent' | 'password' | 'card' | 'event' | 'group-join-request'
type NotificationTone = 'needs_user' | 'error' | 'info'

export interface NotificationEntry {
  key: string
  kind: NotificationKind
  title: string
  /** The second line: what happened, in this surface's words. */
  detail?: string
  /** A message that was not delivered: the chat it is in. Its row opens that chat; its lines fold by it. */
  chatId?: string
  /** When it happened (ms; 0 = not known, drawn without a time). */
  at: number
  read: boolean
  tone?: NotificationTone
  /** A card's or event's tier: its icon, as on the deck. */
  tier?: 'error' | 'warning' | 'success' | 'info'
  /** A card's own web page (`Notice.link`). */
  link?: string
  /** An agent's row opens that session, from history too. */
  agent?: { userId?: string; deviceId: string; sessionId: string }
  /** Who a request of 「新的请求」 is from: its row's face. Never stored, like the rest of a request's content. */
  from?: { id: string; isAgent: boolean }
  /** A request already decided: the word of it, in place of its buttons. Never stored either. */
  outcome?: string
  /** A request of the organization: its row opens this organization page. Never stored either. */
  section?: string
}

const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const READ_MAX = 100
const STORAGE_PREFIX = 'gugu.notifications.v2:'

// @@@request-kind - every entry that is a request (of 「新的请求」: a friend request, a group invitation, a join request to
// a group I manage; of the organization) is this kind. Their content is never stored: only key, time and read
// (`RequestReadMark`).
const REQUEST_KIND = 'group-join-request'
/** Whose a request's key is: each source replaces its own rows and leaves the other's. */
const ofOrganization = (key: string) => key.startsWith('organization-request:')
type RequestReadMark = Pick<NotificationEntry, 'key' | 'at' | 'read'>
type Stored = { entries: NotificationEntry[]; cursors: Record<string, number> }

interface CentreState {
  account: string | null
  entries: NotificationEntry[]
  /** Opaque device-local seen markers, never a source of visible group/identity content. */
  requestReadMarks: Map<string, RequestReadMark>
  /** Per host device: where the next read of its journal starts (agentEventFeed.ts). */
  cursors: Record<string, number>
  listeners: Set<() => void>
}

// One centre per window, shared by the main app and the session page bundles (the same reason the persistent notices
// live on globalThis).
const CENTRE = Symbol.for('gugu.notification.centre')
function centre(): CentreState {
  const holder = globalThis as { [CENTRE]?: CentreState }
  holder[CENTRE] ??= { account: null, entries: [], requestReadMarks: new Map(), cursors: {}, listeners: new Set() }
  return holder[CENTRE]
}

/** 7 days for all; of the read, the latest 100. */
function prune(entries: NotificationEntry[], now = Date.now()): NotificationEntry[] {
  const kept = entries.filter(entry => keeps(entry.at, now))
  const cut = new Set(kept.filter(entry => entry.read).sort((a, b) => b.at - a.at).slice(READ_MAX))
  return cut.size ? kept.filter(entry => !cut.has(entry)) : kept
}

/** Whether a thing from this time is still kept (an older one is not written at all: it would be cut at once). */
function keeps(at: number, now = Date.now()): boolean {
  return at === 0 || now - at <= KEEP_MS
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
    for (const { kind, key, at, read } of state.entries) if (kind === REQUEST_KIND) state.requestReadMarks.set(key, { key, at, read })
    const stored = state.entries.filter(entry => entry.kind !== REQUEST_KIND)
    for (const [key, mark] of state.requestReadMarks) {
      if (!keeps(mark.at)) { state.requestReadMarks.delete(key); continue }
      stored.push({ ...mark, kind: REQUEST_KIND, title: '' })
    }
    const value: Stored = { entries: prune(stored), cursors: state.cursors }
    try { localStorage.setItem(STORAGE_PREFIX + state.account, JSON.stringify(value)) } catch { /* The window keeps them. */ }
  }
  for (const listener of state.listeners) listener()
}

function readStored(account: string): Stored {
  try {
    return (JSON.parse(localStorage.getItem(STORAGE_PREFIX + account) ?? 'null') as Stored | null) ?? { entries: [], cursors: {} }
  } catch { return { entries: [], cursors: {} } }
}

/** The signed-in account whose history the bell shows (null: signed out). Entries written before sign-in are added. */
export function setNotificationAccount(account: string | null): void {
  const state = centre()
  if (state.account === account) return
  const loose = state.account ? [] : state.entries
  state.account = account
  state.requestReadMarks.clear()
  state.cursors = {}
  if (!account) { publish([]); return }
  const stored = readStored(account)
  state.cursors = stored.cursors
  const entries: NotificationEntry[] = []
  for (const entry of stored.entries) {
    if (entry.kind === REQUEST_KIND) state.requestReadMarks.set(entry.key, { key: entry.key, at: entry.at, read: entry.read })
    else entries.push(entry)
  }
  const known = new Set(entries.map(entry => entry.key))
  publish([...entries, ...loose.filter(entry => !known.has(entry.key))])
}

/** One request as the bell shows it; `key` names its source and id (`friend-request:<id>`, …). */
export type RequestNotification = {
  key: string
  at: number
  title: string
  detail: string
  from?: NotificationEntry['from']
  /** Decided (accepted, declined, …): it is read. */
  outcome: string | null
  section?: string
}

/**
 * The contacts store's request lists are the sole permission-checked source. A list whose view is unknown or revoked
 * (its source in `unread`) shows none of its requests, including after disk restore, and keeps their read marks; a
 * request no longer on a list that was read is not drawn. Realtime packets are only wake-ups.
 */
export function setRequestNotifications(account: string, source: readonly RequestNotification[], unread: readonly string[] = [], now = Date.now()): void {
  replaceRequests(account, source, now, key => !ofOrganization(key), key => unread.some(name => key.startsWith(`${name}:`)))
}

/** The organization's requests, one list under the same rules (`null`: not read); every key starts with `organization-request:`. */
export function setOrganizationRequestNotifications(account: string, source: readonly RequestNotification[] | null, now = Date.now()): void {
  replaceRequests(account, source ?? [], now, ofOrganization, () => source === null)
}

function replaceRequests(account: string, source: readonly RequestNotification[], now: number, mine: (key: string) => boolean,
  unreadKey: (key: string) => boolean): void {
  const state = centre()
  if (state.account !== account) return
  const keys = new Set<string>()
  const rows: NotificationEntry[] = []
  for (const item of source) {
    const { key } = item
    if (keys.has(key) || !keeps(item.at, now)) continue
    keys.add(key)
    const mark = state.requestReadMarks.get(key)
    rows.push({ key, kind: REQUEST_KIND, at: item.at, title: item.title, detail: item.detail, from: item.from, outcome: item.outcome ?? undefined,
      section: item.section, read: item.outcome !== null || (mark?.at === item.at && mark.read) })
  }
  let discarded = false
  for (const key of state.requestReadMarks.keys()) {
    if (mine(key) && !keys.has(key) && !unreadKey(key)) { state.requestReadMarks.delete(key); discarded = true }
  }
  const replaced = (entry: NotificationEntry) => entry.kind === REQUEST_KIND && mine(entry.key)
  const previousRows = state.entries.filter(replaced)
  if (!discarded && JSON.stringify(previousRows) === JSON.stringify(rows)) return
  commit([...state.entries.filter(entry => !replaced(entry)), ...rows])
}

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

/** What happened, once: a key already in the bell (or a thing too old to keep) is not written again. */
export function addEntry(entry: Omit<NotificationEntry, 'read'> & { read?: boolean }): void {
  const { entries } = centre()
  if (!keeps(entry.at) || entries.some(item => item.key === entry.key)) return
  commit([...entries, { ...entry, read: entry.read ?? false }])
}

/** Where the next read of this host device's journal starts; undefined: this bell has not met it. */
export function journalCursor(deviceId: string): number | undefined {
  return centre().cursors[deviceId]
}

/** After a read of a device's journal (its events added): where the next one starts; undefined meets it afresh. */
export function setJournalCursor(deviceId: string, cursor: number | undefined): void {
  const state = centre()
  if (state.cursors[deviceId] === cursor) return
  const { [deviceId]: _, ...others } = state.cursors
  state.cursors = cursor === undefined ? others : { ...others, [deviceId]: cursor }
  commit(state.entries)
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
