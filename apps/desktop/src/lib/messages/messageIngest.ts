import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MessageStore, ImMessageBatch, ImMessageCoverage, ImMessagePage, ImMessagePageResult, ImMessageWrite, MessageKey } from '../../session/shared/core/im-messages'
import type { imMessagesController } from '../../../electron/session/main/core/im-messages/controller'
import { createRPCClient } from '../../session/shared/lib/ipc/rpc'
import { desktopIpc } from '../../platform/desktopIpc'
import { createLocalMessageStore } from './localMessageStore'
import { acceptMessageWrites, clearMessageWindows, initializeMessageWindows, messageAccountClosed, messageWindow, messageWindowGeneration, messageWindowStamp, oweMessageWindow, owedMessageWindows, publishRemovals, setMessageWindow, type HeldRemovals } from '../messageWindows'
import { MAX_WINDOW } from '../../store/chatMessageWindow'
const commits = new Map<string, Promise<unknown>>()

// A write reports its own failure to its caller. Subsequent reads need only the ordering.
function pendingCommit(accountId: string) {
  return commits.get(accountId)?.then(() => undefined, () => undefined)
}

/** One store per IndexedDB factory: the page has exactly one (unit tests hand each case a fresh one). */
let phoneStore: { factory: IDBFactory; store: ReturnType<typeof createLocalMessageStore> } | undefined

function phoneMessages(): ReturnType<typeof createLocalMessageStore> {
  if (phoneStore?.factory !== globalThis.indexedDB) phoneStore = { factory: globalThis.indexedDB, store: createLocalMessageStore() }
  return phoneStore.store
}

/**
 * @@@client-state-model - the one place a platform picks where the message store runs: the desktop's session SQLite in
 * the main process, or the same contract over IndexedDB in this renderer. Everything else is platform-free.
 */
function store(): MessageStore {
  const bridge = desktopIpc()
  if (bridge) return createRPCClient<{ imMessages: typeof imMessagesController }>(bridge.invoke).imMessages
  return phoneMessages()
}

/** Native has already proved deletion. Drain this renderer; the desktop's native
 * receiver retired SQLite, while the phone must also retire its separate DB.
 */
export async function retireClosedMessageAccount(accountId: string): Promise<void> {
  clearMessageWindows(accountId)
  await pendingCommit(accountId)
  if (!desktopIpc()) await phoneMessages().retireAccount(accountId)
}

/** Filter display-only network results using the same tombstones that reject late page and channel writes. */
export async function visibleMessageRows<T extends MessageKey>(accountId: string, rows: T[]): Promise<T[]> {
  if (!rows.length) return rows
  const hidden = new Set(await store().hiddenIds(accountId, rows.map(({ id, chat_id }) => ({ id, chat_id }))))
  return hidden.size ? rows.filter(row => !hidden.has(row.id)) : rows
}

export function initializeMessages(accountId: string): void {
  initializeMessageWindows(accountId)
}

/** All renderer writes to the local store, including clears, enter here. */
export async function ingestMessages(accountId: string, batch: ImMessageBatch | 'clear' | (() => ImMessageBatch)): Promise<ImMessageWrite[]> {
  if (batch !== 'clear' && messageAccountClosed(accountId)) throw new DOMException('Local message account is closed', 'AbortError')
  const resolved = typeof batch === 'function' ? batch() : batch
  // A write belongs to the store and the window generation of the moment it was asked for.
  const target = { store: store(), generation: messageWindowGeneration(accountId) }
  const commit = () => commitMessages(accountId, resolved, target)
  const run: Promise<ImMessageWrite[]> = (commits.get(accountId) ?? Promise.resolve()).then(commit, commit)
  commits.set(accountId, run)
  const settle = () => { if (commits.get(accountId) === run) commits.delete(accountId) }
  void run.then(settle, settle)
  return run
}

async function commitMessages(accountId: string, batch: ImMessageBatch | 'clear',
  target: { store: MessageStore; generation: number }): Promise<ImMessageWrite[]> {
  const imMessages = target.store
  if (batch === 'clear') {
    await imMessages.clearAccount(accountId)
    clearMessageWindows(accountId)
    return []
  }
  // A page arriving after explicit logout must not recreate the just-cleared local history.
  if (messageAccountClosed(accountId)) throw new DOMException('Local message account is closed', 'AbortError')
  // Windows rebuilt since (the account opened again) were read from the store; they are not this write's to change.
  const current = () => messageWindowGeneration(accountId) === target.generation
  if (batch.openedFrom && !current()) throw new DOMException('Conversation account changed', 'AbortError')
  const accepted = await imMessages.ingest(accountId, batch)
  if (!current()) return accepted
  const { reads, held } = acceptMessageWrites(accountId, accepted)
  const main = [...new Set([...reads.filter(read => !read.root).map(read => read.chatId), ...owedMessageWindows(accountId)])]
  // @@@commit-publication: what this commit removed goes out even when its read-back fails, and the conversations it
  // could not read back are read again with the account's next commit, whatever that commit writes.
  try {
    await publishWindows(accountId, main, imMessages, held, target.generation)
  } catch (error) {
    if (current()) for (const chatId of main) oweMessageWindow(accountId, chatId, true)
    throw error
  } finally {
    for (const [chatId, ids] of held) {
      if (!current()) break
      publishRemovals(accountId, chatId, ids)
    }
  }
  for (const { chatId, root } of reads) if (root) {
    if (!current()) break
    const page = await imMessages.page(accountId, { chatId, threadRootId: root, limit: MAX_WINDOW })
    if (current()) setMessageWindow(accountId, chatId, root, page.rows)
  }
  return accepted
}

/**
 * `held`: what the commit publishing these removed from them, published with each window (removal, then rows) and
 * taken off the map once out. A read that a later commit to the conversation overtook is not published
 * (@@@commit-publication): that commit publishes its own.
 */
async function publishWindows(accountId: string, chatIds: string[], from = store(), held?: HeldRemovals,
  generation = messageWindowGeneration(accountId)): Promise<void> {
  if (!chatIds.length) return
  // A per-chat stamp can stay unchanged across logout/reopen. A read started by the old view
  // cannot publish rows, removals or retry debt into the new view unless the generation still matches.
  const current = () => messageWindowGeneration(accountId) === generation
  const stamps = new Map(chatIds.map(chatId => [chatId, messageWindowStamp(accountId, chatId)]))
  const rows = await from.windows(accountId, chatIds, MAX_WINDOW)
  for (const chatId of chatIds) {
    if (!current()) return
    const window = rows.filter(row => row.chat_id === chatId)
    const acrossHole = await startsAcrossHole(accountId, chatId, window, from)
    if (!current()) return
    if (messageWindowStamp(accountId, chatId) !== stamps.get(chatId)) continue
    if (held?.has(chatId)) { publishRemovals(accountId, chatId, held.get(chatId)!); held.delete(chatId) }
    if (!current()) return
    setMessageWindow(accountId, chatId, null, window, acrossHole)
    if (current()) oweMessageWindow(accountId, chatId, false)
  }
}

// @@@contiguous-window - a window starting past the newest row published before starts across a hole only when no range
// the store covers joins the two: a burst larger than the window, or numbers thread replies took, leave none.
async function startsAcrossHole(accountId: string, chatId: string, rows: readonly MessageItem[], from: MessageStore): Promise<boolean> {
  const seqs = (list: readonly MessageItem[]) => list.filter(row => !row.thread_root_id && row.seq > 0).map(row => row.seq)
  const before = Math.max(0, ...seqs(messageWindow(accountId, chatId) ?? [])), start = Math.min(...seqs(rows))
  if (!before || start <= before + 1) return false
  const { ranges } = await from.coverage(accountId, chatId)
  return !ranges.some(range => !range.threadRootId && range.fromSeq <= before && range.toSeq >= start)
}

export async function prefetchMessages(accountId: string, chatIds: string[]): Promise<void> {
  if (messageWindow(accountId, '') !== null) await publishWindows(accountId, chatIds)
}

export function readMessagePage(accountId: string, page: ImMessagePage): Promise<ImMessagePageResult> {
  return store().page(accountId, page)
}

export async function readMessageCoverage(accountId: string, chatId: string): Promise<ImMessageCoverage> {
  // A leave already queued by the list precedes an open after rejoining. Its tombstone belongs in the
  // opening snapshot. Writes arriving after this point still have to pass the transaction's access check.
  const pending = pendingCommit(accountId)
  if (pending) await pending
  return store().coverage(accountId, chatId)
}

/**
 * The number the conversation is held to here: its stored ranges' newest (@@@range-ev). Read before a page is asked for,
 * it is what that page is as of: the server answers at least that, and every later event still reaches the store.
 */
export async function heldMessageEv(accountId: string, chatId: string): Promise<number> {
  return Math.max(0, ...(await readMessageCoverage(accountId, chatId)).ranges.map(range => range.ev))
}

/**
 * `ev`: heldMessageEv read before the page was asked for. Answers the page as the store holds it: a row it kept newer
 * (its channel delivered a later change) or refused (deleted meanwhile) is shown as stored, not as the page read it.
 */
export async function ingestMessagePage(accountId: string, rows: MessageItem[], ev: number, chatId: string,
  limit: number, beforeSeq?: number, afterSeq?: number, threadRootId: string | null = null, rawCount = rows.length): Promise<MessageItem[]> {
  const fromSeq = afterSeq !== undefined ? afterSeq + 1 : rawCount < limit ? 1 : rows[0]?.seq
  const toSeq = beforeSeq !== undefined ? beforeSeq - 1 : rows[rows.length - 1]?.seq
  const applied = await ingestMessages(accountId, { writes: rows.map(message => ({ type: 'put', message })),     ranges: fromSeq !== undefined && toSeq !== undefined && fromSeq <= toSeq
      ? [{ chatId, threadRootId, fromSeq, toSeq, ev }] : [] })
  const stored = new Map(applied.flatMap(write => write.type === 'put' ? [[write.message.id, write.message] as const] : []))
  return rows.flatMap(row => stored.get(row.id) ?? [])
}
