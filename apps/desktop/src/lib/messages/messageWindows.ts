import type { MessageItem } from '@gugu/core/shared/types/chat'
import { orderMessages } from '@gugu/core/shared/ui/messageTimeline'
import { shallowEqualMessage } from '@gugu/core/shared/ui/messageListModels'
import type { ImMessageWrite } from '../../session/shared/core/im-messages'
import { MAX_WINDOW } from '../../store/chatMessageWindow'

type Window = { chatId: string; root: string | null; rows: MessageItem[] }
const accounts = new Map<string, Map<string, Window>>()
/** Accounts whose local history was explicitly cleared (logout): a late write must not bring it back until they open again. */
const closed = new Set<string>()
/** Each open (or close) of an account starts a new generation of its windows. */
const generations = new Map<string, number>()
export function messageWindowGeneration(accountId: string): number { return generations.get(accountId) ?? 0 }
const nextGeneration = (accountId: string) => generations.set(accountId, messageWindowGeneration(accountId) + 1)
const key = (chatId: string, root: string | null) => JSON.stringify([chatId, root])
/**
 * One viewport cache per account; a rebind replaces the previous one. null rows = the conversation left. Rows only add
 * to the cache, so a deletion names its ids, and so do rows the tail left behind across a hole (`behind`).
 */
type Publish = (chatId: string, rows: MessageItem[] | null, deletedIds?: readonly string[], behind?: readonly string[]) => void
const publishers = new Map<string, Publish>()
/**
 * Conversations a batch cleared (null) or deleted rows of, and wrote main-stream rows into again: what went is published
 * with the window read back after it, in one moment, so the cache never shows them emptied in between (a view change
 * deletes its stored rows and writes them anew in one batch).
 */
const refilling = new Map<string, Map<string, string[] | null>>()

export function publishMessageWindows(accountId: string, publish: Publish): void {
  publishers.set(accountId, publish)
}

/** Opening an account starts its windows from the store (they are a mirror of it); prefetch publishes them again. */
export function initializeMessageWindows(accountId: string): void {
  closed.delete(accountId)
  releaseHeld(accountId)
  nextGeneration(accountId)
  accounts.set(accountId, new Map())
}

/** `acrossHole`: the store holds nothing joining this window to the one published before (@@@contiguous-window). */
export function setMessageWindow(accountId: string, chatId: string, root: string | null, rows: readonly MessageItem[], acrossHole = false): void {
  const windows = accounts.get(accountId)
  if (!windows) return
  if (root) for (const [id, window] of windows) if (window.chatId === chatId && window.root && window.root !== root) windows.delete(id)
  // A store read returns fresh objects for unchanged rows: keep the published ones, and publish only a real change.
  const previous = windows.get(key(chatId, root))?.rows ?? []
  const shown = new Map(previous.map(row => [row.id, row]))
  const sorted = orderMessages(rows).slice(-MAX_WINDOW).map(row => { const old = shown.get(row.id); return old && shallowEqualMessage(old, row) ? old : row })
  windows.set(key(chatId, root), { chatId, root, rows: sorted })
  const unchanged = previous.length === sorted.length && sorted.every((row, index) => row === previous[index])
  const gone = root ? undefined : refilling.get(accountId)?.get(chatId)
  if (gone !== undefined) { refilling.get(accountId)!.delete(chatId); publishGone(accountId, chatId, gone) }
  if (root || (unchanged && gone === undefined)) return
  // @@@contiguous-window: the cache only adds what is published. Across a hole, what was published before is named as
  // left behind, so it is not shown joined to the new stretch.
  const kept = new Set(sorted.map(row => row.id))
  const behind = acrossHole ? previous.filter(row => row.seq > 0 && !kept.has(row.id)).map(row => row.id) : []
  publishers.get(accountId)?.(chatId, sorted, undefined, behind.length ? behind : undefined)
}

/** Null means the account is not open (logged out or not yet initialized). An empty window is still authoritative. */
export function messageWindow(accountId: string, chatId: string, root: string | null = null): MessageItem[] | null {
  return accounts.has(accountId) ? accounts.get(accountId)!.get(key(chatId, root))?.rows ?? [] : null
}

/**
 * What a batch held for its read-back and has not published, published now: the read-back failed, or the account's
 * windows start over. A deletion is never dropped unshown (the cache would keep the rows).
 */
export function releaseHeld(accountId: string, chatIds?: readonly string[]): void {
  const held = refilling.get(accountId)
  if (!held) return
  for (const [chatId, ids] of [...held]) if (!chatIds || chatIds.includes(chatId)) { held.delete(chatId); publishGone(accountId, chatId, ids) }
}

/** Rows that went (null: the whole conversation). */
function publishGone(accountId: string, chatId: string, ids: readonly string[] | null): void {
  if (ids) publishers.get(accountId)?.(chatId, [], ids)
  else publishers.get(accountId)?.(chatId, null)
}

/** What a batch deleted (null: the whole conversation): held for its read-back if it writes rows there again, else published now. */
function went(accountId: string, held: Map<string, string[] | null>, refilled: ReadonlySet<string>, chatId: string, ids: string[] | null): void {
  if (!refilled.has(chatId)) publishGone(accountId, chatId, ids)
  else if (ids === null) held.set(chatId, null)
  else if (held.get(chatId) !== null) held.set(chatId, [...held.get(chatId) ?? [], ...ids])
}

/** Return streams needing a query: deletions can expose older rows outside the bounded map. */
export function acceptMessageWrites(accountId: string, writes: readonly ImMessageWrite[]): { chatId: string; root: string | null }[] {
  const windows = accounts.get(accountId)
  if (!windows) return []
  const reads = new Map<string, { chatId: string; root: string | null }>()
  const refilled = new Set(writes.flatMap(write => write.type === 'put' && !write.message.thread_root_id ? [write.message.chat_id] : []))
  const held = refilling.get(accountId) ?? new Map<string, string[] | null>()
  if (refilled.size) refilling.set(accountId, held)
  for (const write of writes) {
    if (write.type === 'deleteChat') {
      for (const [id, window] of windows) if (window.chatId === write.chatId) windows.delete(id)
      went(accountId, held, refilled, write.chatId, null)
    } else if (write.type === 'put') {
      const row = write.message, root = row.thread_root_id ?? null, id = key(row.chat_id, root)
      // A main-stream row is read back with its window (@@@contiguous-window): it may be history the window leaves out.
      if (!root) reads.set(id, { chatId: row.chat_id, root })
      else if (windows.has(id)) {
        reads.set(id, { chatId: row.chat_id, root })
        setMessageWindow(accountId, row.chat_id, root, [...windows.get(id)?.rows.filter(value => value.id !== row.id) ?? [], row])
      }
      for (const [threadId, window] of windows) if (window.chatId === row.chat_id && window.root === row.id) {
        reads.set(threadId, { chatId: row.chat_id, root: window.root })
      }
    } else if (write.type === 'delete') {
      for (const [id, window] of windows) if (window.chatId === write.chatId) {
        window.rows = window.rows.filter(row => row.id !== write.id)
        reads.set(id, { chatId: window.chatId, root: window.root })
      }
      went(accountId, held, refilled, write.chatId, [write.id])
    }
  }
  return [...reads.values()]
}

export function clearMessageWindows(accountId: string): void { releaseHeld(accountId); accounts.delete(accountId); closed.add(accountId); nextGeneration(accountId) }

/** Logged out on this device since it last opened. An account not opened yet is not closed: its writes simply land. */
export function messageAccountClosed(accountId: string): boolean { return closed.has(accountId) }
