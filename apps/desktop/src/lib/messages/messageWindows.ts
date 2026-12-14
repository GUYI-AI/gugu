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
 * @@@commit-publication - per conversation, how many commits changed its main stream: a window read that began before
 * the last of them is stale (that commit publishes its own), so it is not published.
 */
const stamps = new Map<string, Map<string, number>>()
export function messageWindowStamp(accountId: string, chatId: string): number { return stamps.get(accountId)?.get(chatId) ?? 0 }
/** The conversation whose main stream a write changes, if any. */
function mainChange(write: ImMessageWrite): string | null {
  if (write.type === 'delete' || write.type === 'deleteChat') return write.chatId
  return write.type === 'put' && !write.message.thread_root_id ? write.message.chat_id : null
}
function stamp(accountId: string, write: ImMessageWrite): void {
  const chatId = mainChange(write)
  if (chatId === null) return
  const chats = stamps.get(accountId) ?? new Map<string, number>()
  stamps.set(accountId, chats.set(chatId, (chats.get(chatId) ?? 0) + 1))
}
/** Conversations whose read-back failed after their commit: the next commit of the account reads them again. */
const owed = new Map<string, Set<string>>()
export function owedMessageWindows(accountId: string): string[] { return [...owed.get(accountId) ?? []] }
export function oweMessageWindow(accountId: string, chatId: string, owes: boolean): void {
  const chats = owed.get(accountId) ?? new Set<string>()
  if (owes) owed.set(accountId, chats.add(chatId))
  else chats.delete(chatId)
}

export function publishMessageWindows(accountId: string, publish: Publish): void {
  publishers.set(accountId, publish)
}

/** Opening an account starts its windows from the store (they are a mirror of it); prefetch publishes them again. */
export function initializeMessageWindows(accountId: string): void {
  closed.delete(accountId)
  owed.delete(accountId)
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
  if (root || unchanged) return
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

/** What a commit removed from a conversation it also writes main-stream rows into (null: the whole conversation). */
export type HeldRemovals = Map<string, string[] | null>

/** Rows that went (null: the whole conversation). */
export function publishRemovals(accountId: string, chatId: string, ids: readonly string[] | null): void {
  if (ids) publishers.get(accountId)?.(chatId, [], ids)
  else publishers.get(accountId)?.(chatId, null)
}

/**
 * Return streams needing a query (deletions can expose older rows outside the bounded map), and what this commit
 * removed from a conversation it also writes main-stream rows into (@@@commit-publication): those removals go out with
 * that commit's read-back, removal then rows in one moment, so the list is never shown emptied in between. Others go
 * out now.
 */
export function acceptMessageWrites(accountId: string, writes: readonly ImMessageWrite[]): { reads: { chatId: string; root: string | null }[]; held: HeldRemovals } {
  const windows = accounts.get(accountId)
  const held: HeldRemovals = new Map()
  if (!windows) return { reads: [], held }
  const reads = new Map<string, { chatId: string; root: string | null }>()
  const refilled = new Set(writes.flatMap(write => write.type === 'put' && mainChange(write) ? [write.message.chat_id] : []))
  const remove = (chatId: string, ids: string[] | null) => {
    if (!refilled.has(chatId)) publishRemovals(accountId, chatId, ids)
    else if (ids === null) held.set(chatId, null)
    else if (held.get(chatId) !== null) held.set(chatId, [...held.get(chatId) ?? [], ...ids])
  }
  for (const write of writes) {
    stamp(accountId, write)
    if (write.type === 'deleteChat') {
      for (const [id, window] of windows) if (window.chatId === write.chatId) windows.delete(id)
      remove(write.chatId, null)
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
      remove(write.chatId, [write.id])
    }
  }
  return { reads: [...reads.values()], held }
}

export function clearMessageWindows(accountId: string): void { accounts.delete(accountId); owed.delete(accountId); closed.add(accountId); nextGeneration(accountId) }

/** Logged out on this device since it last opened. An account not opened yet is not closed: its writes simply land. */
export function messageAccountClosed(accountId: string): boolean { return closed.has(accountId) }
