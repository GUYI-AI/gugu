/**
 * @@@account-log - what changes for this account that is no conversation: friends, requests, devices, names, files. The
 * server numbers it and says each new number on the account's own topic; this holds the number it has read to, in memory,
 * and hands what was read to who asked for those events.
 *
 * - Here, a number came: pages from there, up to PAGES of them. Still not at the end, or the server no longer holds what
 *   comes next: my whole list once, whose answer carries the number to go on from (@@@jump).
 * - After a break: the pages from where it was, at once, as if a number came, beside my list (no number waits for its
 *   answer). With no number held (none yet, or jumped), my list's answer says it. What could not be read before is read again.
 * - At the start: nothing is read. My list's first answer says the number; whoever is on screen reads its own present
 *   value once.
 * - Its topic stood again alone: as if a number came. With the whole connection: my list's answer says the number.
 */
import { userChannel } from '../chatChannelNames'
import type { listenAccount } from '../connection'
import type { Channels } from '../connection/channels'
import type { Clock } from '../connection/clock'
import type { Link } from '../connection/link'
import { rendererLogger } from '../log'
import { readToldAgain } from '../replica'
import { compareVersion } from '../sync/conversation'
import { list, record, text } from '../sync/wire'
import { ACCOUNT_REVISION_EVENTS, type AccountRevisionEvent, type AccountRevisionOperation } from './accountEvents'

/** chat.sync_since answers at most this many rows. */
export const PAGE = 500
/**
 * @@@pages - pages read in a row, none reaching the end, before jumping (@@@jump). Measured on a shared test backend
 * (12-07): a page of 500 rows is about 19 KB and 80–110 ms, about 0.2 s on a phone link; so 8 pages are 1–2 s, read one
 * after another in the background, holding up no conversation (my list is read on its own). Further behind than that:
 * it jumps, and what the skipped rows said is known only to whoever reads it again (@@@told-again).
 */
export const PAGES = 8
const LOG = 'account log'
const log = rendererLogger('account/log')

export type AccountRevisionListener = (operations: readonly AccountRevisionOperation[]) => void | Promise<void>
/** What was said meanwhile is not known: whatever this one keeps from it is read again, as when it is first drawn. */
export type AccountRevisionResync = () => void | Promise<void>
export type AccountListeners = ReturnType<typeof createAccountListeners>

/** Who reads the log's events, for as long as they are drawn: they outlive the account they are told about. */
export function createAccountListeners(clock: Clock) {
  type Entry = { key: string; events: ReadonlySet<string>; listener: AccountRevisionListener; resync?: AccountRevisionResync }
  /** The account's models the log tells of (@@@told-again): what most of those who listen keep. */
  const models: Entry = { key: `${LOG}:models`, events: new Set(), listener: () => undefined, resync: () => readToldAgain('log') }
  const failedModels = () => readToldAgain('log', query => query.state.status === 'error')
  const entries = new Set<Entry>([models])
  let count = 0

  /**
   * One that fails reads what it keeps when its turn comes: it holds up nobody else, and no event is kept for it. Of the
   * models, those whose read failed.
   */
  function run(entry: Entry, act: () => void | Promise<void>): void {
    void (async () => act())().then(() => { if (entries.has(entry)) clock.done(entry.key) }, (error: unknown) => {
      log.error({ events: [...entry.events], error: String(error) }, 'a reader of the account log failed')
      const { resync } = entry
      if (!entries.has(entry)) return
      if (resync && entry !== models) clock.failed(entry.key, () => run(entry, resync))
      else clock.failed(models.key, () => run(models, failedModels))
    })
  }

  return {
    /**
     * One call for all its events of a page, in order. Who begins to listen reads what it draws by itself. `resync`: for one
     * that keeps anything besides the account's models.
     */
    subscribe(events: AccountRevisionEvent | readonly AccountRevisionEvent[], listener: AccountRevisionListener, resync?: AccountRevisionResync): () => void {
      const claimed = typeof events === 'string' ? [events] : events
      for (const event of claimed) if (!(ACCOUNT_REVISION_EVENTS as readonly string[]).includes(event)) throw new Error(`unknown account revision event: ${event}`)
      const entry: Entry = { key: `${LOG}:${count += 1}`, events: new Set(claimed), listener, resync }
      entries.add(entry)
      return () => { entries.delete(entry); clock.done(entry.key) }
    },
    tell(operations: readonly AccountRevisionOperation[]): void {
      for (const entry of [...entries]) {
        const mine = operations.filter(operation => entry.events.has(operation.event))
        if (mine.length) run(entry, () => entry.listener(mine))
      }
    },
    resync(): void { for (const entry of [...entries]) if (entry.resync) run(entry, entry.resync) },
    /** Of the models, those whose read failed: read again. */
    readFailed(): void { run(models, failedModels) },
  }
}

/** A page of the log, gapless from just after `cursor`. */
function readPage(data: unknown, cursor: string): { operations: AccountRevisionOperation[]; hasMore: boolean } {
  const raw = record(data, 'sync_since')
  if (typeof raw.has_more !== 'boolean') throw new Error('sync_since requires has_more')
  let last = BigInt(cursor)
  const operations = list(raw, 'operations', 'sync_since').map((value): AccountRevisionOperation => {
    const operation = record(value, 'sync_since operation'), revision = text(operation, 'revision', 'sync_since operation')
    last += 1n
    if (revision !== String(last)) throw new Error(`sync_since answered revision ${revision} where ${last} comes next`)
    return { revision, event: text(operation, 'event', 'sync_since operation'), payload: operation.payload }
  })
  return { operations, hasMore: raw.has_more }
}

/** The server no longer holds the rows after this number. */
const isGap = (error: unknown): boolean => /^revision gap after \d+, first available (?:\d+|<NULL>)$/.test(String((error as { message?: unknown } | null)?.message))

/** The number an announcement carries; null: it carries none this can read, so it is asked for. */
export function headOf(payload: unknown): string | null {
  const revision = (payload as { revision?: unknown } | null)?.revision
  const said = typeof revision === 'number' && Number.isSafeInteger(revision) ? String(revision) : revision
  return typeof said === 'string' && /^(0|[1-9]\d*)$/.test(said) ? said : null
}

export function createAccountLog(at: {
  accountId: string
  listen: typeof listenAccount
  onSettled: Channels['onSettled']
  link: Pick<Link, 'onLook' | 'breaks'>
  clock: Clock
  listeners: Pick<AccountListeners, 'tell' | 'resync' | 'readFailed'>
  /** chat.sync_since: the rows after this number, at most PAGE. */
  since: (cursor: string) => Promise<unknown>
  /** Reads my whole list, whose answer comes back through `whole`. It keeps its own failure on the clock. */
  readWhole: () => Promise<unknown>
}) {
  const { clock } = at
  /** Null: my list has not said it since the last break. */
  let cursor: string | null = null
  let reading = false
  /** The link's breaks when the page out was sent (link.breaks): sent before the last break, it may not hold what came since. */
  let sentAt = 0
  /** What was announced and is not read yet, the highest; `head` null: not which number. */
  let news: { head: string | null } | null = null
  let stoodAgain = false
  /** My list was read to go on from, and no page has come since. */
  let jumped = false
  /** Pages read in a row, each one short of the end; a return counts afresh. */
  let pages = 0
  /**
   * @@@floor - jumped: what was read and told, up to here. An answer of my list from before it (one sent earlier and
   * answered late) would go back over rows already told: it is not taken, and my list is read again at the clock's turn.
   */
  let floor: string | null = null
  /** An answer under the floor came: my list is asked again at the clock's turn. */
  let asking = false
  let stopped = false

  /** What was announced while something else was read. */
  const wakeForNews = (): void => { if (news) wake(news.head) }
  function wake(head: string | null): void {
    if (stopped || (head !== null && cursor !== null && compareVersion(head, cursor) <= 0)) return
    if (!news || head === null || (news.head !== null && compareVersion(news.head, head) < 0)) news = { head }
    if (cursor !== null && !reading && !clock.waiting(LOG)) void page(cursor)
  }

  async function page(from: string): Promise<void> {
    reading = true
    sentAt = at.link.breaks()
    news = null
    try {
      const { operations, hasMore } = readPage(await at.since(from), from)
      // Jumped meanwhile: my list is as of a newer number than this page began from.
      if (stopped || cursor !== from) return
      const end = operations.at(-1)?.revision ?? from
      if (hasMore && pages + 1 >= PAGES) { jump(end); return }
      pages = hasMore ? pages + 1 : 0
      cursor = end
      jumped = false
      clock.done(LOG)
      at.listeners.tell(operations)
      if (hasMore) news = { head: null } // the next page, at once (finally)
    } catch (error) {
      if (stopped || cursor !== from) return
      if (isGap(error)) { jump(from); return }
      log.error({ error: String(error) }, 'the account log could not be read')
      clock.failed(LOG, () => wake(null))
    } finally {
      reading = false
      wakeForNews()
    }
  }

  /**
   * @@@jump - too far behind to follow: where my list stands says where to go on from, if its answer is not from before
   * `known`, the rows read and told (@@@floor). Too far behind again right after it: at the clock's next turn, not at once.
   */
  function jump(known: string): void {
    pages = 0
    if (jumped) { jumped = false; clock.failed(LOG, () => wake(null)); return }
    jumped = true
    cursor = null
    if (floor === null || compareVersion(floor, known) < 0) floor = known
    wake(String(BigInt(known) + 1n))
    void at.readWhole().catch(() => undefined)
  }
  /** My list once more, unless an answer that could be taken came meanwhile. */
  const askAgain = (): void => { asking = false; if (!stopped && cursor === null) void at.readWhole().catch(() => undefined) }
  /** Go on from the number my list said: whatever was told before it is read again. */
  function take(revision: string): void {
    floor = null
    // An answer that could be taken came before the turn: nothing is asked again, and a page may go now.
    if (asking) { asking = false; clock.done(LOG) }
    cursor = revision
    at.listeners.resync()
    wakeForNews()
  }

  const stops = [
    at.listen(at.accountId, 'im_revision_advanced', payload => wake(headOf(payload)), (again) => { stoodAgain ||= again }),
    at.onSettled((topics) => {
      if (stoodAgain && !topics.includes(userChannel(at.accountId))) wake(null)
      stoodAgain = false
    }),
    // What was said meanwhile is in the log from where it was: read from there now, beside my list. What could not be
    // read before is read again now. A page sent since the break is that read (the return wakes the clock before it says
    // look, and a page that failed went again then); one sent before it is followed by one more, as my list is
    // (listRead: a whole read from before the last break is sent again).
    at.link.onLook(() => {
      jumped = false
      pages = 0
      asking = false
      clock.done(LOG)
      at.listeners.readFailed()
      if (cursor !== null && (!reading || sentAt < at.link.breaks())) wake(null)
    }),
  ]
  return {
    /** A number is announced by another way than the topic (a push, the desktop's main process); null: not which. */
    wake,
    /** My whole list came, as of this number. */
    whole(revision: string): void {
      if (cursor !== null) { wake(revision); return }
      // @@@floor - not on from before what was told. Asked again at the clock's turn, not from inside this answer: the
      // read it answers is still the one out until it is over, and asking now would only join it.
      if (floor !== null && compareVersion(revision, floor) < 0) { asking = true; clock.failed(LOG, askAgain); return }
      take(revision)
    },
    stop(): void {
      stopped = true
      for (const stop of stops) stop()
      clock.done(LOG)
    },
  }
}
