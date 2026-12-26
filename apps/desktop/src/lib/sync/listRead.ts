/**
 * @@@list-read - when my list is read, and what its channels write (SPEC 2.2, 3, 4). The table says what is owed; this
 * asks for it, one answer at a time, and puts what fails on the retry clock: the whole list under one key, each
 * conversation under its own, so a bad one holds back no other.
 *
 * - The link is back, or this starts: the whole list at once, joins or no joins. Once the joins of that connection are
 *   answered, once more: what was said between the first answer and a channel's standing was told to nobody.
 * - A group's channel fell alone and stands again, its numbers skip, or an event came without its value: those
 *   conversations by id, in one request.
 * - Nothing else reads. A push writes its value.
 */
import { headChannel, userChannel } from '../chatChannelNames'
import type { ChannelState, Channels } from '../connection/channels'
import type { Clock } from '../connection/clock'
import type { Link } from '../connection/link'
import { askPeople, type Identity, type PeopleAsk } from '../account/displayIdentity'
import { rendererLogger } from '../log'
import { announceRoomChange } from '../roomChanges'
import { cacheFate } from './access'
import type { CellTable, Change } from './cells'
import { isListed, type Conversation, type NewMessage } from '@gugu/core/shared/chat-list/conversation'
import { MY_LIST_BY_ID } from '@gugu/core/shared/chat-list/wire'
import { aliasKey, readMyList, readPeople } from './listAnswers'
import { doubtOf, readHeadEvent, readUserEvent, type ListEvent } from './listEvents'

const WHOLE = 'list'
/** What the table owes, read on the list's own account: one key on the reads' clock. */
const OWED = 'list:owed'
const log = rendererLogger('sync/list')

/** A message a push brought; `first`: the first push of it (@@@announced), what App packages take. Banners take every one. */
export type Announced = { id: string; message: NewMessage; first: boolean }
/** One event as it came, for what is drawn outside the list. `group` null: my own channel. */
export type ListNotice = { group: string | null; event: string; payload: unknown }

type ListReadPorts = {
  viewerId: string
  table: CellTable
  connection: Pick<Channels, 'listen' | 'settled' | 'onSettled'>
  link: Pick<Link, 'onLook' | 'breaks' | 'state'>
  clock: Clock
  server: {
    /** chat.my_list: these conversations, or my whole list. */
    myList: (ids: readonly string[] | null) => Promise<unknown>
    /** chat.is_member: whether I still have a seat in it. */
    isMember: (id: string) => Promise<boolean>
    /** chat.list_topics_of_chat: the ids of the group's topics that still exist. */
    topicsOf: (group: string) => Promise<readonly string[]>
  }
  /** People an answer brought, as of `sent`: stored before the rows that name them are drawn. */
  people: (rows: Identity[], sent: PeopleAsk) => Promise<void>
  /** People an event brought: stored when not held; one held who looks other is read by id. */
  heard: (rows: Identity[]) => Promise<void>
  /** Named without their person (@@@unnamed). */
  unnamed: (ids: readonly string[]) => void
  /** The whole list is being read, came (with the account log's number it is as of), or could not be read. */
  whole: (state: 'reading' | 'failed' | { revision: string }) => void
  /** A read's answer is written, the whole list's or some conversations'. */
  answered?: () => void
  /** Messages to announce: only what a channel brought, once each. */
  announce: (messages: readonly Announced[]) => void
  /** What an event said besides my rows, after it is written. */
  told: (notice: ListNotice) => void
  /** This group's channel stands again after a break, or skipped something. */
  behind: (group: string) => void
  /** It is out of my list, and it is settled whether I may still read it: if not, its stored messages go. */
  decided: (id: string, readable: boolean) => void
}

export function createListRead(at: ListReadPorts) {
  const { viewerId, table, clock, server } = at
  let stopped = false
  /** The whole read that is out. `since`: how often the link had broken when it went, if every join was answered by then. */
  let whole: { since: number | null; run: Promise<void> } | null = null
  /** Reads by id on their way that settle what is owed (the list's own, a caller's confirmation): each id to its read. */
  const reading = new Map<string, Promise<void>>()
  /** Nothing was listed when this started: a first sign-in, or nothing kept here. */
  let startedEmpty = false
  /** A whole read has answered since this started. */
  let wholeTaken = false
  /**
   * @@@first-whole - the group channels the first whole read brought, until each has had a first answer (stood, refused,
   * unanswered, fell), on the connection they were joined on. Meanwhile nothing is read by id for their standing; once
   * the last has answered, the list is read once more, and the first whole read sent since that answers ends it (one out
   * before does not, and one that fails is tried again on the clock). Retries of the channels, and other channels, are no
   * matter of it.
   */
  let firstHeads: { breaks: number; brought: ReadonlySet<string>; left: Set<string> } | null = null
  const keys = new Set<string>()
  const heads = new Map<string, () => void>()
  /** Groups whose channel refused me since it last stood: asked about once. */
  const refused = new Set<string>()
  /** Out of my list, and not settled yet whether their messages stay (access.ts). */
  const undecided = new Set<string>()
  const asking = new Set<string>()
  const stops: Array<() => void> = []

  const retry = (key: string, run: () => void): void => { if (!stopped) { keys.add(key); clock.failed(key, run) } }
  const done = (key: string): void => { if (keys.delete(key)) clock.done(key) }

  // ── Reads ────────────────────────────────────────────────────────────────

  async function read(asked: readonly string[] | null): Promise<void> {
    const sent = table.send(), sentPeople = askPeople()
    const { rows, people, unnamed, aliases, revision } = readMyList(await server.myList(asked))
    if (stopped) return
    // Without their names the rows are still right, so a store that refuses them does not hold up the list.
    await at.people(people, sentPeople).catch((error: unknown) => log.error({ error: String(error), people: people.length }, 'the people of my list could not be stored'))
    if (stopped) return
    const first = !asked && startedEmpty && !wholeTaken, before = first ? new Set(heads.keys()) : null
    table.write([{ kind: 'read', asked, rows, sent },
      ...aliases.map((alias): Change => ({ kind: 'fact', key: aliasKey(alias), value: alias.alias, sent }))])
    at.unnamed(unnamed)
    if (before) {
      const brought = [...heads.keys()].filter(group => !before.has(group))
      if (brought.length) firstHeads = { breaks: at.link.breaks(), brought: new Set(brought), left: new Set(brought) }
    }
    if (!asked) wholeTaken = true
    if (!asked) at.whole({ revision })
    at.answered?.()
  }

  function readWhole(): Promise<void> {
    at.whole('reading')
    const since = at.connection.settled('first') ? at.link.breaks() : null
    // Sent after the first channels all answered: it answers for them (@@@first-whole).
    const answers = firstHeads && !firstHeads.left.size ? firstHeads : null
    const run = read(null).then(() => { done(WHOLE); if (answers && firstHeads === answers) firstHeads = null }, (error: unknown) => {
      if (stopped) return
      log.error({ error: String(error) }, 'my list could not be read')
      // One that another has followed is nobody's any more.
      if (whole?.run === run) {
        at.whole('failed')
        retry(WHOLE, look)
      }
      throw error
    }).finally(() => { if (whole?.run === run) whole = null; pay() })
    whole = { since, run }
    return run
  }
  const tryWhole = (): void => void readWhole().catch(() => undefined)

  /**
   * The link is back, the person is, or its turn came after a failure: what is new is drawn soon. One that is out already
   * does that, however often the link broke meanwhile; what it misses, the read after the joins brings.
   */
  function look(): void { if (!whole) tryWhole() }

  /** One read of these ids, known as theirs while it is out: another for them waits for it instead of going too. */
  function readOf(ids: readonly string[]): Promise<void> {
    const run = read(ids).finally(() => { for (const id of ids) if (reading.get(id) === run) reading.delete(id) })
    for (const id of ids) reading.set(id, run)
    return run
  }

  function readIds(ids: readonly string[]): void {
    readOf(ids).then(() => { for (const id of ids) done(`${WHOLE}:${id}`) }, (error: unknown) => {
      log.error({ error: String(error), conversations: ids.length }, 'conversations could not be read')
      // What failed together comes due together, and goes again as one request.
      for (const id of ids) retry(`${WHOLE}:${id}`, later)
    }).finally(pay)
  }

  /**
   * These ids read once, now: a settling read out for an id is its read, waited for. What is out is looked at again
   * right before anything goes, since one may have gone for an id while another was waited for. An id waits for one
   * such read at most: when it fails, so does this, with its failure (a later one would be another round, and rounds
   * of failures need not end). An id goes only when none was out for it. `settles`: this one is a settling read too.
   */
  async function readNamed(ids: readonly string[], settles: boolean): Promise<void> {
    let left = [...ids]
    const waited = new Set<string>()
    for (;;) {
      const out = new Map<Promise<void>, string[]>()
      for (const id of left) {
        const run = reading.get(id)
        if (run && !waited.has(id)) out.set(run, [...out.get(run) ?? [], id])
      }
      // Nothing to wait for: it goes in this moment, as a read always did.
      if (!out.size) break
      const failures: unknown[] = []
      await Promise.all([...out].map(([run, its]) => {
        for (const id of its) waited.add(id)
        return run.catch((error: unknown) => { failures.push(error) })
      }))
      if (failures.length) throw failures[0]
      left = left.filter(id => !waited.has(id))
    }
    for (let i = 0; i < left.length; i += MY_LIST_BY_ID) await (settles ? readOf : read)(left.slice(i, i + MY_LIST_BY_ID))
  }

  let soon = false
  /** Everything of this moment first: conversations that come due together are one request. */
  function later(): void {
    if (soon) return
    soon = true
    setTimeout(() => { soon = false; pay() }, 0)
  }

  /** Reads what the table owes, except what is being read or waits for its turn. What the list reads on its own goes when
   * its clock may run (the link up, what was written gone first); held till then, and worked out again when it goes. */
  function pay(): void {
    if (stopped) return
    keys.add(OWED)
    clock.when(OWED, payNow)
  }
  function payNow(): void {
    if (stopped) return
    if (firstHeads && firstHeads.breaks !== at.link.breaks()) firstHeads = null // a new connection: the ordinary return
    if (firstHeads) {
      // What a read must answer goes now (a lack to read back, a sought one), but for the groups (and their topics) the first
      // whole read brought: what their channels said, standing or refused, is the coming whole read's.
      const { brought } = firstHeads
      const theirs = (id: string): boolean => { const chat = table.get(id)?.chat?.value; return brought.has(chat?.kind === 'topic' ? chat.source_chat_id ?? id : id) }
      const sought = table.unsettled().filter(id => !theirs(id) && !reading.has(id) && !clock.waiting(`${WHOLE}:${id}`))
      for (let i = 0; i < sought.length; i += MY_LIST_BY_ID) readIds(sought.slice(i, i + MY_LIST_BY_ID))
      readForFirst()
      return
    }
    const owed = table.owed()
    if (owed === 'all') {
      // Not before the joins are answered: the channels that stand later would owe it again. One sent before that does not
      // hold it up: it may have gone out on a connection that died without a word, and ends only at its deadline.
      // @@@first-whole - except on a start with nothing listed, before a whole read has answered: that read is what tells
      // which groups' channels to join; sent before it answers, this would be followed by a read by id for each of them as
      // its channel stood. Its answer, and the first answers of the channels it brought, come first.
      if (startedEmpty && !wholeTaken) return
      if (whole?.since !== at.link.breaks() && !clock.waiting(WHOLE) && at.connection.settled('first')) tryWhole()
      return
    }
    const ids = owed.filter(id => !reading.has(id) && !clock.waiting(`${WHOLE}:${id}`))
    for (let i = 0; i < ids.length; i += MY_LIST_BY_ID) readIds(ids.slice(i, i + MY_LIST_BY_ID))
  }

  // ── Channels ─────────────────────────────────────────────────────────────

  function took(group: string | null, event: string, payload: unknown): void {
    let said: ListEvent
    try {
      said = group === null ? readUserEvent(event, payload, viewerId) : readHeadEvent(group, event, payload, viewerId)
    } catch (error) {
      refuse(group, event, payload, error)
      return
    }
    const { people, unnamed } = readPeople(said.people, said.changes.map(change => change.kind === 'row' ? change.row.peer_user_id : null))
    if (people.length) void at.heard(people).catch((error: unknown) => log.error({ error: String(error) }, 'the people of an event could not be stored'))
    // A group's roster is said as its conversation's channel says one: the rosters, an open line and a warm window hear it.
    if (group !== null && said.roster) announceRoomChange(viewerId, group, 'roster', said.roster.v, said.roster.seats)
    const firsts = new Set(table.write(said.changes).map(({ message }) => message))
    at.unnamed(unnamed)
    // A topic's messages reach every member of its group: one I do not list announces nothing.
    at.announce(said.changes.flatMap(change => change.kind === 'message' && isListed(table.get(change.id))
      ? [{ id: change.id, message: change.message, first: firsts.has(change.message) }] : []))
    at.told({ group, event, payload })
    later()
  }

  /** An event outside the contract is a defect on one side of it: said so loudly, and what it was about is read. */
  function refuse(group: string | null, event: string, payload: unknown, error: unknown): void {
    log.error({ channel: group === null ? 'user' : 'head', event, error: String(error) }, 'a list event was refused')
    const about = doubtOf(payload, group)
    if (about) { table.write([about]); later(); return }
    // It names nothing, so it may have been about any of them. On the clock: a channel that keeps saying it is no storm.
    table.write([{ kind: 'stood', channel: userChannel(viewerId) }])
    if (!whole && !clock.waiting(WHOLE)) retry(WHOLE, look)
  }

  function follow(group: string): void {
    const channel = headChannel(group)
    let again = false
    heads.set(group, at.connection.listen(channel, '*', (payload, event) => took(group, event, payload), (state: ChannelState) => {
      if (state === 'stood') {
        refused.delete(group)
        table.write([{ kind: 'stood', channel }])
        if (again) at.behind(group)
        again = true
      } else if (state === 'fell') table.write([{ kind: 'dropped', channel }])
      else if (state === 'refused' && !refused.has(group)) {
        refused.add(group)
        table.write([{ kind: 'sought', ids: [group, ...topicsHeld(group)] }])
        // Owed now: neither its first answer (had already) nor the connection settling (its retries keep it unsettled) pays.
        later()
      }
      // After what it said is written: the read it may start is sent after this channel stood.
      firstAnswer(group)
    }))
  }
  /** One of the first whole read's channels had its first answer, or was let go: the last of them reads the list once more. */
  function firstAnswer(group: string): void {
    if (!firstHeads?.left.has(group)) return
    if (firstHeads.breaks !== at.link.breaks()) { firstHeads = null; return }
    firstHeads.left.delete(group)
    readForFirst()
  }
  /** The first channels have all answered: the list once more, unless a whole read is out or waits for its turn (then
   * once that is over: a read out from before answers for none of them, and a failed one is tried again on the clock). */
  function readForFirst(): void {
    if (firstHeads && !firstHeads.left.size && !whole && !clock.waiting(WHOLE)) tryWhole()
  }
  const topicsHeld = (group: string): string[] => table.listed().filter(c => c.chat?.value.source_chat_id === group).map(c => c.id)

  /** The group channels are those of the groups in my list. */
  function followed(id: string, c: Conversation): void {
    const wanted = isListed(c) && c.chat?.value.kind === 'group'
    if (wanted === heads.has(id)) return
    if (wanted) { follow(id); return }
    heads.get(id)!()
    heads.delete(id)
    refused.delete(id)
    // Let go before it first answered: no answer will come, so it is waited for no more (@@@first-whole).
    firstAnswer(id)
  }

  // ── What stays stored ────────────────────────────────────────────────────

  function decide(): void {
    for (const id of undecided) {
      const fate = cacheFate(table.get(id)!, table.get)
      if ('ask' in fate) { ask(fate.ask, fate.id); continue }
      undecided.delete(id)
      at.decided(id, fate.keep)
    }
  }

  function ask(what: 'seat' | 'row' | 'topics', id: string): void {
    const key = `${what}:${id}`
    if (asking.has(key) || clock.waiting(key)) return
    keys.add(key)
    clock.when(key, () => {
      asking.add(key)
      answerOf(what, id).then(() => { asking.delete(key); done(key); decide() }, (error: unknown) => {
        asking.delete(key)
        log.error({ error: String(error), what }, 'whether a conversation may still be read could not be asked')
        retry(key, decide)
      })
    })
  }

  async function answerOf(what: 'seat' | 'row' | 'topics', id: string): Promise<void> {
    if (what === 'row') { await read([id]); return }
    const sent = table.send()
    if (what === 'seat') {
      const value = await server.isMember(id)
      if (!stopped) table.write([{ kind: 'readable', id, value, sent }])
      return
    }
    const still = new Set(await server.topicsOf(id))
    if (stopped) return
    table.write([...undecided].filter(topic => table.get(topic)!.chat?.value.source_chat_id === id)
      .map(topic => ({ kind: 'readable', id: topic, value: still.has(topic), sent })))
  }

  function changed(ids: Iterable<string>): void {
    for (const id of ids) {
      const c = table.get(id)
      if (!c) continue
      followed(id, c)
      if (c.listed && c.listed.out !== null) undecided.add(id)
      else undecided.delete(id)
    }
    decide()
  }

  return {
    start(): void {
      stops.push(table.subscribe(changed), at.link.onLook(look), at.connection.onSettled(pay, pay))
      const channel = userChannel(viewerId)
      stops.push(at.connection.listen(channel, '*', (payload, event) => took(null, event, payload), (state) => {
        if (state === 'stood') table.write([{ kind: 'stood', channel }])
        else if (state === 'fell') table.write([{ kind: 'dropped', channel }])
      }))
      startedEmpty = table.listed().length === 0
      changed(table.all().map(c => c.id))
      keys.add(WHOLE)
      clock.when(WHOLE, tryWhole)
    },
    /** Somebody asks for the whole list now; it goes whatever is known of the link, and its failure is theirs to hear. */
    refresh: (): Promise<void> => whole?.run ?? readWhole(),
    /**
     * Somebody names conversations that may not be in the list yet: read now, their failure theirs to hear. A row it could
     * not order (@@@two-orders) is read again by id before it returns, once: the caller takes what it finds then for the
     * answer. Not while the link is down, and not a second time; what is still owed then is read as the list's own.
     */
    async readNow(ids: readonly string[]): Promise<void> {
      try {
        // Another person's ask out for these ids is not waited for: it may have gone on a connection that died.
        await readNamed(ids, false)
        // Its own ids, whether or not the whole list is owed too: that is read on its own, and is not their answer.
        const again = at.link.state() === 'down' ? [] : table.unsettled(ids)
        if (again.length) await readNamed(again, true)
      } finally { later() }
    },
    /** Something was written that may have to be read. */
    pay: later,
    /** Out of my list, with its messages' fate open: it is stored, so that a restart goes on asking. */
    isUndecided: (id: string): boolean => undecided.has(id),
    stop(): void {
      stopped = true
      for (const stop of [...stops, ...heads.values()]) stop()
      for (const key of keys) clock.done(key)
    },
  }
}
