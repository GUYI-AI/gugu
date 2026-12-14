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
 * - Closed stays closed: an entry is known by its key alone. A card that comes again under the key of an entry still in the
 *   bell stays there; a producer whose thing reaches a new state names that state in its key.
 * - History (what is over, and events): per account, on this device only (read state does not sync across devices); 7 days
 *   or the latest 100. What is still true is not history and is kept, however old: a card the person closed that still
 *   holds is what keeps it closed.
 */
import type { RequestTab } from './messages/requestHistory'

/** Requests waiting on me, listed by the contacts store: a join request to a group I manage, a friend request to me. */
export type RequestKind = 'group-join-request' | 'friend-request'
type NotificationKind = 'agent' | 'password' | 'card' | 'event' | RequestKind
type NotificationTone = 'needs_user' | 'error' | 'handled' | 'info'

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
  /** A request's row opens 「新的请求」 on this tab. */
  requestTab?: RequestTab
  /** An agent session's row opens that session, from history too. */
  agent?: { userId?: string; deviceId: string; sessionId: string }
}

const HISTORY_MS = 7 * 24 * 60 * 60 * 1000
const HISTORY_MAX = 100
const STORAGE_PREFIX = 'gugu.notifications.v1:'

const REQUEST_KINDS: ReadonlySet<string> = new Set<RequestKind>(['group-join-request', 'friend-request'])
const isRequest = (entry: Pick<NotificationEntry, 'kind'>) => REQUEST_KINDS.has(entry.kind)
type RequestReadMark = Pick<NotificationEntry, 'key' | 'kind' | 'at' | 'read' | 'handled'>

interface CentreState {
  account: string | null
  entries: NotificationEntry[]
  /** Opaque device-local seen markers of requests, never a source of visible group/identity content. */
  requestReadMarks: Map<string, RequestReadMark>
  listeners: Set<() => void>
}

// One centre per window, shared by the main app and the session page bundles (the same reason the persistent notices
// live on globalThis).
const CENTRE = Symbol.for('gugu.notification.centre')
function centre(): CentreState {
  const holder = globalThis as { [CENTRE]?: CentreState }
  holder[CENTRE] ??= { account: null, entries: [], requestReadMarks: new Map(), listeners: new Set() }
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
    for (const entry of state.entries) if (isRequest(entry)) state.requestReadMarks.set(entry.key, requestReadMark(entry))
    const stored = state.entries.filter(entry => !isRequest(entry))
    for (const [key, mark] of state.requestReadMarks) {
      if (mark.handled && !historyKeeps(mark.handled.at)) { state.requestReadMarks.delete(key); continue }
      stored.push({ ...mark, title: '' })
    }
    try { localStorage.setItem(STORAGE_PREFIX + state.account, JSON.stringify(prune(stored))) } catch { /* The window keeps them. */ }
  }
  for (const listener of state.listeners) listener()
}

function requestReadMark({ key, kind, at, read, handled }: NotificationEntry): RequestReadMark {
  return { key, kind, at, read, handled: handled ? { at: handled.at, outcome: '' } : undefined }
}

function readStored(account: string): NotificationEntry[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_PREFIX + account) ?? '[]') as NotificationEntry[] } catch { return [] }
}

/** The signed-in account whose history the bell shows (null: signed out). Entries written before sign-in are kept. */
export function setNotificationAccount(account: string | null): void {
  const state = centre()
  if (state.account === account) return
  const loose = state.account ? [] : state.entries
  state.account = account
  state.requestReadMarks.clear()
  if (!account) { publish([]); return }
  const stored = readStored(account)
  const byKey = new Map<string, NotificationEntry>()
  for (const entry of stored) {
    if (isRequest(entry)) state.requestReadMarks.set(entry.key, requestReadMark(entry))
    else byKey.set(entry.key, entry)
  }
  for (const entry of loose) byKey.set(entry.key, { ...byKey.get(entry.key), ...entry })
  publish([...byKey.values()])
}

export type RequestNotification = {
  requestId: string
  at: number
  title: string
  detail: string
  outcome: string | null
  /** The tab of 「新的请求」 the row opens. */
  tab: RequestTab
}

/**
 * The contacts store's reading of one kind of request is that kind's sole permission-checked source. Its unknown/revoked
 * view (`null`) suppresses that kind entirely, including after disk restore; the other kind is untouched. Realtime
 * packets are only wake-ups. A request the reading no longer lists leaves the bell; one listed with an outcome is history.
 */
export function setRequestNotifications(account: string, kind: RequestKind, source: readonly RequestNotification[] | null, now = Date.now()): void {
  const state = centre()
  if (state.account !== account) return
  const keys = new Set<string>()
  const rows: NotificationEntry[] = []
  for (const item of source ?? []) {
    const key = `${kind}:${item.requestId}`
    if (keys.has(key)) continue
    keys.add(key)
    const prior = state.requestReadMarks.get(key)
    const previous = prior?.at === item.at ? prior : undefined
    const decidedAt = previous?.handled?.at ?? (previous ? now : item.at)
    if (item.outcome !== null && !historyKeeps(decidedAt, now)) continue
    rows.push({
      key, kind, at: item.at, title: item.title, detail: item.detail, requestTab: item.tab,
      read: item.outcome !== null || (!previous?.handled && previous?.read === true),
      handled: item.outcome !== null ? { at: decidedAt, outcome: item.outcome } : undefined,
    })
  }
  let discarded = false
  if (source !== null) {
    for (const [key, mark] of state.requestReadMarks) {
      if (mark.kind === kind && !keys.has(key)) { state.requestReadMarks.delete(key); discarded = true }
    }
  }
  const previousRows = state.entries.filter(entry => entry.kind === kind)
  if (!discarded && JSON.stringify(previousRows) === JSON.stringify(rows)) return
  commit([...state.entries.filter(entry => entry.kind !== kind), ...rows])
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

/**
 * A source's list read again: its entries (of `kind`) that are not on it any more are over. `outcome` gives each its words,
 * or null to leave it (a source that cannot tell yet).
 */
export function settleUnlisted(kind: NotificationKind, listed: ReadonlySet<string>, outcome: (entry: NotificationEntry) => string | null): void {
  for (const entry of readEntries()) {
    if (entry.kind !== kind || entry.handled || listed.has(entry.key)) continue
    const words = outcome(entry)
    if (words !== null) settleEntry(entry.key, words)
  }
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
