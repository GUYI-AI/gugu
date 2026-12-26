import { badgeCount, badgeRowOf, type BadgeRow } from '@gugu/core/shared/chat-list/attention'
import { emptyConversation, withRow } from '@gugu/core/shared/chat-list/conversation'
import { MY_LIST_BY_ID, readListRow } from '@gugu/core/shared/chat-list/wire'
import type { LocalConversationHides } from '@gugu/core/shared/ui/chatModels'

const UNREAD_DEBOUNCE_MS = 2_000

type Deps = {
  viewerId: string
  /** chat.my_list as this account: every listed conversation, or only `ids`. */
  myList: (ids?: readonly string[]) => Promise<unknown>
  /** This device's hides for this account (view state, panel `hidden`), read now. */
  hides: () => LocalConversationHides
  /** The badge changed (and once, first). */
  report: (count: number) => void
  /** A read failed: said, and that read tried again (from `retryMs`, doubling to a minute; at once on the next event). */
  failed: (error: unknown) => void
  /** The groups whose head channel is to be heard (those of the listed conversations): said when they change. */
  groups: (groups: ReadonlySet<string>) => void
  debounceMs?: number
  retryMs?: number
}

/**
 * @@@account-unread - design §3/§3a: this account's unread badge, counted in its own process as the page counts it
 * (core chat-list badgeCount over my_list rows, this device's hides applied), for the window to show beside the account.
 *
 * Its channels first, then its list, as the page's list (lib/sync/listRead.ts): `joined` (each successful subscription of
 * `user:<id>`, the first and every one after a drop) reads the whole list; `headJoined` (the same for a group's
 * `chat:<group>:head`, which alone carries the group's public messages and whom they call) reads that group and its
 * topics. Every event names its conversation and only those are read again, merged over `debounceMs`. An event heard while a read is out is read after it, over what it answered — nothing
 * said between the subscription and the whole answer is lost. A failed read is tried again (backing off) until it answers.
 * ❌ A whole read on a clock "in case": an event missed is a bug, found at its cause.
 */
export function createAccountUnread(deps: Deps) {
  const rows = new Map<string, BadgeRow>()
  let whole = false, named = new Set<string>(), running: Promise<void> | null = null, timer: ReturnType<typeof setTimeout> | null = null
  let reported: number | null = null, stopped = false, backoff = 0, groups = new Set<string>()

  const readRows = (answer: unknown, what: string) => {
    const raw = answer as { rows?: unknown; complete?: unknown } | null
    if (!raw || raw.complete !== true || !Array.isArray(raw.rows)) throw new Error(`${what} answered in part or not at all`)
    return raw.rows.map(row => readListRow(row, what))
  }
  const take = (row: ReturnType<typeof readListRow>) => {
    const badge = badgeRowOf(withRow(emptyConversation(row.id), row, 1, 1, deps.viewerId))
    if (badge) rows.set(row.id, badge)
    else rows.delete(row.id)
  }
  const recount = () => {
    const count = badgeCount([...rows.values()], deps.hides())
    if (count !== reported) { reported = count; deps.report(count) }
    const now = new Set([...rows.values()].flatMap(row => row.kind === 'group' ? [row.id] : row.source_chat_id ? [row.source_chat_id] : []))
    if (now.size !== groups.size || [...now].some(group => !groups.has(group))) { groups = now; deps.groups(now) }
  }
  const read = async (): Promise<void> => {
    if (whole) {
      whole = false
      const answer = readRows(await deps.myList(), 'my_list')
      rows.clear()
      for (const row of answer) take(row)
      recount()
      return
    }
    const ids = [...named]
    named = new Set()
    if (!ids.length) return
    const answer: ReturnType<typeof readRows> = []
    for (let i = 0; i < ids.length; i += MY_LIST_BY_ID) answer.push(...readRows(await deps.myList(ids.slice(i, i + MY_LIST_BY_ID)), 'my_list by id'))
    const found = new Set(answer.map(row => row.id))
    for (const row of answer) take(row)
    // Asked for and not listed: no longer in my list (left, removed, deleted).
    for (const id of ids) if (!found.has(id)) rows.delete(id)
    recount()
  }
  const pump = (): void => {
    if (stopped || running || (!whole && !named.size)) return
    const wholeAsked = whole, ids = [...named]
    let failedNow = false
    running = read().then(() => { backoff = 0 }, (error: unknown) => {
      // The same read again: what it was for is still owed.
      if (wholeAsked) whole = true
      for (const id of ids) named.add(id)
      failedNow = true
      backoff = Math.min(backoff ? backoff * 2 : deps.retryMs ?? 5_000, 60_000)
      deps.failed(error)
    }).finally(() => {
      running = null
      if (failedNow) schedule(backoff)
      else if (whole) pump()
      else if (named.size) schedule()
    })
  }
  const schedule = (delay = deps.debounceMs ?? UNREAD_DEBOUNCE_MS): void => {
    if (stopped || timer) return
    timer = setTimeout(() => { timer = null; pump() }, delay)
    timer.unref?.()
  }
  const name = (ids: readonly string[]) => { for (const id of ids) named.add(id); if (!running) schedule() }
  return {
    /** `user:<id>` is subscribed (again): the whole list is read, after whatever read is out. */
    joined(): void { whole = true; pump() },
    /** An event of `user:<id>`: the conversation it names is read again. */
    event(payload: unknown): void {
      const id = (payload as { chat_id?: unknown } | null)?.chat_id
      if (typeof id !== 'string') { deps.failed(new Error('a user channel event names no conversation')); whole = true; pump(); return }
      name([id])
    },
    /** `chat:<group>:head` is subscribed (again): the group and its topics held are read, as what was said before is not heard. */
    headJoined(group: string): void {
      name([group, ...[...rows.values()].filter(row => row.source_chat_id === group).map(row => row.id)])
    },
    /** An event of `chat:<group>:head`: the topic it names, else the group. */
    headEvent(group: string, payload: unknown): void {
      const topic = (payload as { topic_id?: unknown } | null)?.topic_id
      name([typeof topic === 'string' ? topic : group])
    },
    /** This device's hides changed: counted again from what is held. */
    hidesChanged(): void { if (reported !== null) recount() },
    stop(): void { stopped = true; if (timer) clearTimeout(timer) },
  }
}
