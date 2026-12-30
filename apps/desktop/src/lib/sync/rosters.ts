/**
 * @@@roster-cell - who sits in a room: its seats (role, type, listen mode), one fact of the table per room, read only
 * while somebody looks at them (SPEC 1, 2.2). A group's are as new as the version its head channel announces, a topic's
 * as the one its own channel does; a room nobody looks at is only known to have moved.
 *
 * - Somebody begins to look, or asks, and the seats are not current: read at once. Another channel being joined (the
 *   conversation just opened) holds up nobody's seats.
 * - A group shown in an open conversation: each open of its line says the version of its seats (`lined`), after a break
 *   too; what is held is current while it is that version, the head channel standing again or not.
 * - Any other group, while its own head channel is still being joined: seats held (on disk) are drawn and read once the
 *   channels were answered; none held are read at once, and once more after the head stands (it may have moved between).
 *   That second read goes once `roster_v` is in my_list.
 * - Looked at, and a version came, or the group's channel stood again: read once, all rooms of that moment in one request.
 */
import { askPeople, peopleFromRows, type Identity, type PeopleAsk } from '../account/displayIdentity'
import type { RosterSeat as EventSeat, SittingSeat } from './rosterSeats'
import { headChannel } from '../chatChannelNames'
import type { Channels } from '../connection/channels'
import type { Clock } from '../connection/clock'
import type { Link } from '../connection/link'
import { rendererLogger } from '../log'
import { AccountCacheResetError } from '../localSyncDb'
import type { CellTable } from './cells'
import { isListed } from '@gugu/core/shared/chat-list/conversation'
import { readRosters, seatsWhole, type Roster, type RosterSeat, type StoredRoster } from './listAnswers'
import { rosterKey } from './listEvents'

/** One seat of a room that came, left, or changed role or listen mode; `memberId` null: the room moved and who is not known. */
export type RosterChange = { chatId: string; memberId: string | null; left: boolean }

const PREFIX = rosterKey('')
/** chat.list_rosters answers at most this many rooms. */
const BATCH = 200
/** Rosters whose write to disk failed are written again on the clock under this key, this many times in a row at most. */
const STORE = 'rosters:store', STORE_TRIES = 5
const log = rendererLogger('sync/rosters')

/** The seats that differ between two whole reads of a room. */
function seatsMoved(chatId: string, before: readonly RosterSeat[], after: readonly RosterSeat[]): RosterChange[] {
  const held = new Map(before.map(seat => [seat.user_id, seat]))
  const changes: RosterChange[] = []
  for (const seat of after) {
    const old = held.get(seat.user_id)
    held.delete(seat.user_id)
    if (!old || old.role !== seat.role || old.type !== seat.type || old.listen_mode !== seat.listen_mode) changes.push({ chatId, memberId: seat.user_id, left: false })
  }
  return [...changes, ...[...held.keys()].map(memberId => ({ chatId, memberId, left: true }))]
}

/**
 * @@@roster-floor-kept - the newest roster version this account knows of a room only goes up, whatever said it (an event, a
 * whole read, the disk): the table's owed version keeps it past what is held, and every roster key the table writes goes
 * to disk from there, the owed version with it. A room never read keeps only that version (no seats are made up).
 */
export function restoredRoster(stored: StoredRoster): { value: Roster | undefined; v?: string; owed?: string } {
  const owed = stored.owed === undefined ? {} : { owed: String(stored.owed) }
  if (!('seats' in stored)) return { value: undefined, ...owed }
  if (!seatsWhole(stored.seats)) return { value: undefined, owed: String(Math.max(stored.v, stored.owed ?? -1)) }
  return { value: { chat_id: stored.chat_id, v: stored.v, seats: stored.seats }, v: String(stored.v), ...owed }
}

export type Rosters = ReturnType<typeof createRosters>

export function createRosters(at: {
  table: CellTable
  connection: Pick<Channels, 'settled' | 'answering' | 'onAnswered'>
  /** A line shows it: its opens say the version of its seats. */
  lined: (id: string) => boolean
  link: Pick<Link, 'onLook' | 'onReturn'>
  clock: Clock
  /** chat.list_rosters of these rooms. */
  read: (ids: readonly string[]) => Promise<unknown>
  /** Stored before the seats that name them are drawn. */
  people: (rows: Identity[], sent: PeopleAsk) => Promise<void>
  /** People a seat event brought: stored when not held; one held who looks other is read by id. */
  heard: (rows: Identity[]) => Promise<void>
  /** Named without their person (@@@unnamed). */
  unnamed: (ids: readonly string[]) => void
  /** Rooms looked at whose seats were read. */
  changed: (ids: readonly string[]) => void
  moved: (changes: readonly RosterChange[]) => void
  /** To disk, or off it (null); a failure is said by the caller and tried again here. */
  store: (rooms: ReadonlyMap<string, StoredRoster | null>) => Promise<void>
}) {
  const { table, clock } = at
  // Only a review needs to hear that an answer is no longer current. Normal lists keep drawing the held seats.
  const reviewers = new Set<() => void>()
  const reviewChanged = () => { for (const listener of reviewers) listener() }
  let whole: 'reading' | 'failed' | 'answered' | undefined
  /** Who is looked at: by how many, and since when a room without a standing head channel is to have been read. */
  const looked = new Map<string, { count: number; since: number; failed?: boolean; listeners?: Set<() => void> }>()
  const reading = new Map<string, { run: Promise<void>; sent: number }>()
  let stopped = false
  let soon = false
  /** Reads of a group's seats, until the channels were answered. */
  const waiting: Array<() => void> = []
  /** Rooms whose last write to disk failed, and how many times in a row: tried again on the clock, at most STORE_TRIES. */
  const unstored = new Set<string>()
  let storeFailures = 0

  const get = (id: string): Roster | null | undefined => table.fact(rosterKey(id)) as Roster | null | undefined
  const isGroup = (id: string): boolean => { const c = table.get(id); return !!c && isListed(c) && c.chat?.value.kind === 'group' }
  /** Since when what is held must have been read: a group's since its head stood, unless a line says its version. */
  const isCurrent = (id: string): boolean => table.factIsCurrent(rosterKey(id),
    (isGroup(id) && !at.lined(id) ? table.stoodAt(headChannel(id)) : undefined) ?? looked.get(id)?.since ?? Infinity)
  /** Held, of a group no line shows, whose head is still being joined: it waits for the answers, read before it would be read again after. */
  const headComing = (id: string): boolean =>
    isGroup(id) && !at.lined(id) && get(id) !== undefined && table.stoodAt(headChannel(id)) === undefined && at.connection.answering()

  async function readBatch(ids: readonly string[], sent: number): Promise<void> {
    const sentPeople = askPeople()
    const { rooms, people, unnamed } = readRosters(await at.read(ids))
    if (stopped) return
    await at.people(people, sentPeople)
    if (stopped) return
    at.unnamed(unnamed)
    const answered = new Map(rooms.map(room => [room.chat_id, room]))
    const before = new Map(ids.map(id => [id, get(id)]))
    // `null`: the room was asked for and not answered, I have no seat in it.
    table.write(ids.map(id => { const room = answered.get(id) ?? null; return { kind: 'fact', key: rosterKey(id), value: room, ...(room ? { v: String(room.v) } : {}), sent } }))
    const moved = ids.flatMap(id => { const was = before.get(id), now = get(id); return was && now && now !== was ? seatsMoved(id, was.seats, now.seats) : [] })
    const drawn = ids.filter(id => looked.has(id))
    // Even an HTTP success can still owe the announced version. Keep a manual retry available.
    for (const id of drawn) looked.get(id)!.failed = !isCurrent(id)
    if (drawn.length) {
      at.changed(drawn)
      reviewChanged()
    }
    if (moved.length) at.moved(moved)
  }

  /** Its failure is the caller's, and on the clock for who goes on looking. */
  function readNow(ids: readonly string[]): Promise<void> {
    const sent = table.send()
    const run = readBatch(ids, sent).then(() => {
      for (const id of ids) {
        // As of an older version than was announced: the server said it before this answer could see it.
        if (looked.has(id) && !isCurrent(id)) clock.failed(rosterKey(id), later)
        else clock.done(rosterKey(id))
      }
    }, (error: unknown) => {
      if (!stopped) {
        log.error({ error: String(error), rooms: ids.length }, 'rosters could not be read')
        // Keep the held seats on screen, but tell a review when their replacement could not be read.
        // Do not publish a successful cell read: that refreshes replicas.
        const notify = new Set<() => void>()
        for (const id of ids) {
          const look = looked.get(id)
          if (!look) continue
          clock.failed(rosterKey(id), later)
          if (isCurrent(id) || look.failed) continue
          look.failed = true
          look.listeners?.forEach(listener => notify.add(listener))
        }
        for (const listener of notify) listener()
        reviewChanged()
      }
      throw error
    }).finally(() => { for (const id of ids) if (reading.get(id)?.run === run) reading.delete(id) })
    for (const id of ids) reading.set(id, { run, sent })
    return run
  }

  /** The one way to disk (@@@roster-floor-kept): what is held, with the version owed past it. */
  function store(ids: readonly string[]): void {
    const rooms = new Map<string, StoredRoster | null>()
    for (const chatId of ids) {
      const held = get(chatId), owed = Number(table.owedVersion(rosterKey(chatId)) ?? -1)
      if (held === null) rooms.set(chatId, null)
      else if (held || owed >= 0) rooms.set(chatId, { ...held ?? { chat_id: chatId }, ...(owed > (held?.v ?? -1) ? { owed } : {}) } as StoredRoster)
    }
    if (!rooms.size) return
    at.store(rooms).then(() => {
      for (const chatId of rooms.keys()) unstored.delete(chatId)
      if (!unstored.size) { storeFailures = 0; clock.done(STORE) }
    }, (error: unknown) => {
      if (error instanceof AccountCacheResetError) {
        // These cells were held before the cache reset. Read seats still being watched, rather than restoring them from memory.
        unstored.clear()
        storeFailures = 0
        clock.done(STORE)
        if (looked.size) doubt(() => true)
        return
      }
      for (const chatId of rooms.keys()) unstored.add(chatId)
      if (stopped || ++storeFailures >= STORE_TRIES) return
      clock.failed(STORE, () => { const again = [...unstored]; unstored.clear(); store(again) })
    })
  }

  function pay(): void {
    if (stopped) return
    const ids = [...looked.keys()].filter(id => !isCurrent(id) && !reading.has(id) && !clock.waiting(rosterKey(id))
      // Channels stand one by one: once all were answered, or the connection ended, it is one request.
      && !headComing(id))
    for (let i = 0; i < ids.length; i += BATCH) void readNow(ids.slice(i, i + BATCH)).catch(() => undefined)
  }
  function later(): void {
    if (soon || stopped) return
    soon = true
    setTimeout(() => { soon = false; pay() }, 0)
  }
  /** What nothing announced while it could not be told is in doubt: `which` of the rooms looked at. */
  function doubt(which: (id: string) => boolean): void {
    for (const [id, look] of looked) if (which(id)) look.since = table.send()
    reviewChanged()
    later()
  }

  const stops = [
    table.subscribe((keys) => {
      const unseen: RosterChange[] = [], ids: string[] = []
      for (const key of keys) {
        if (!key.startsWith(PREFIX)) continue
        const chatId = key.slice(PREFIX.length)
        ids.push(chatId)
        if (!looked.has(chatId) && !table.factIsCurrent(key, 0) && !reading.has(chatId)) unseen.push({ chatId, memberId: null, left: false })
      }
      store(ids)
      if (unseen.length) at.moved(unseen)
      if (looked.size) later()
    }),
    at.connection.onAnswered(() => { for (const go of waiting.splice(0)) go(); later() }),
    // A group's waits for its channel to stand again, and is read once. A topic's has no channel that always listens.
    at.link.onLook(() => doubt(id => !isGroup(id))),
    at.link.onReturn(() => { if (!at.connection.settled()) doubt(isGroup) }),
  ]

  return {
    /**
     * @@@roster-delta - a roster event's seats on what is held, when they follow it (its version is the one before): the
     * seats move with no read, people who came are stored from the event, and it says what moved. False: not applied.
     */
    seated(id: string, v: number, seats: readonly EventSeat[]): boolean {
      const held = get(id)
      if (!held || held.v !== v - 1) return false
      const was = new Map(held.seats.map(seat => [seat.user_id, seat]))
      const now = new Map(seats.map(seat => [seat.user_id, seat]))
      const sits = (seat: SittingSeat): RosterSeat => {
        const joined_at = seat.joined_at ?? was.get(seat.user_id)?.joined_at
        return { user_id: seat.user_id, role: seat.role as RosterSeat['role'], type: seat.type, listen_mode: seat.listen_mode, ...(joined_at ? { joined_at } : {}), joined_seq: seat.joined_seq, last_read_seq: seat.last_read_seq }
      }
      // Who came, or sat down again in one commit (a new joined_at), stands where a whole read puts them: (joined_at, user_id).
      const placed = (seat: EventSeat): seat is SittingSeat => !seat.left && (!was.has(seat.user_id) || (!!seat.joined_at && seat.joined_at !== was.get(seat.user_id)!.joined_at))
      const next = held.seats.flatMap(seat => { const moved = now.get(seat.user_id); return !moved ? [seat] : moved.left || placed(moved) ? [] : [sits(moved)] })
      const after = (a: RosterSeat, b: RosterSeat) => !!a.joined_at && !!b.joined_at && (a.joined_at > b.joined_at || (a.joined_at === b.joined_at && a.user_id > b.user_id))
      for (const seat of seats) {
        if (!placed(seat)) continue
        const place = sits(seat), at = next.findIndex(other => after(other, place))
        next.splice(at < 0 ? next.length : at, 0, place)
      }
      const people = seats.flatMap(seat => seat.person ? peopleFromRows([{ ...seat.person, id: seat.user_id, type: seat.type }]) : [])
      const sent = table.send()
      if (people.length) void at.heard(people).catch((error: unknown) => log.error({ error: String(error) }, 'the people of a seat event could not be stored'))
      const room = { ...held, v, seats: next }
      table.write([{ kind: 'fact', key: rosterKey(id), value: room, v: String(v), sent }])
      if (looked.has(id)) at.changed([id])
      at.moved(seats.map(seat => ({ chatId: id, memberId: seat.user_id, left: seat.left })))
      return true
    },
    /**
     * The newest roster version this account has of the room: held (read, or applied from events) or announced since.
     * Every open of its conversation must answer at least this (@@@roster-delta); it moves with the window closed too.
     */
    version: (id: string): number => Math.max(get(id)?.v ?? -1, Number(table.owedVersion(rosterKey(id)) ?? -1)),
    /** Who sits in it as held, old or not; `null`: I have no seat in it; undefined: never read. */
    get,
    failed: (id: string) => looked.get(id)?.failed === true,
    review: {
      whole(state: 'reading' | 'failed' | 'answered') {
        whole = state
        reviewChanged()
      },
      subscribe(listener: () => void) {
        reviewers.add(listener)
        const stop = table.subscribe(listener)
        return () => { stop(); reviewers.delete(listener) }
      },
      /** Recheck the group set as well as each version, even before the new list reaches React. */
      snapshot(viewerId: string, ids: readonly string[]) {
        if (whole === 'failed') return 'list-error'
        if (ids.some(id => !isCurrent(id) && looked.get(id)?.failed)) return 'roster-error'
        if (whole === 'reading' || !table.hasWholeList()) return 'pending'
        if (table.unsettled().length) return 'list-error'
        const groups = new Set(table.listed()
          .filter(c => c.chat?.value.kind === 'group' && c.chat.value.status === 'active').map(c => c.id))
        if (groups.size !== ids.length || ids.some(id => !groups.has(id) || !isCurrent(id))) return 'pending'
        return JSON.stringify([viewerId, ids.map(id => [id, get(id)?.v ?? null])])
      },
    },
    /** A manual retry rejoins the existing batch. Keep answered and in-flight rooms out of it. */
    retryFailed(ids: readonly string[]): void {
      if (stopped) return
      const notify = new Set<() => void>()
      for (const id of ids) {
        const look = looked.get(id)
        if (!look?.failed || reading.has(id) || isCurrent(id)) continue
        look.failed = false
        look.listeners?.forEach(listener => notify.add(listener))
        const key = rosterKey(id)
        clock.done(key)
        clock.when(key, later)
      }
      for (const listener of notify) listener()
      reviewChanged()
    },
    /** These rooms' seats are drawn from now on, until the answer is called. */
    look(ids: readonly string[], onFailure?: () => void): () => void {
      const mine = [...new Set(ids)]
      for (const id of mine) {
        if (!looked.has(id)) looked.set(id, { count: 0, since: reading.get(id)?.sent ?? table.send() })
        const look = looked.get(id)!
        look.count += 1
        if (onFailure) (look.listeners ??= new Set()).add(onFailure)
      }
      later()
      return () => {
        for (const id of mine) {
          const look = looked.get(id)!
          if (onFailure) look.listeners?.delete(onFailure)
          look.count -= 1
          if (look.count > 0) continue
          looked.delete(id)
          clock.done(rosterKey(id))
        }
      }
    },
    /** Its seats, current: held, or read now; a failure is the caller's to hear. */
    async read(id: string): Promise<Roster | null> {
      if (!isCurrent(id) && headComing(id)) await new Promise<void>(resolve => { waiting.push(resolve) })
      if (!isCurrent(id)) await (reading.get(id)?.run ?? readNow([id]))
      return get(id) ?? null
    },
    stop(): void {
      // A write that failed and waits for its turn is tried once more now: the account may not start again soon.
      if (unstored.size) store([...unstored])
      stopped = true
      for (const stop of stops) stop()
      for (const id of looked.keys()) clock.done(rosterKey(id))
      clock.done(STORE)
      for (const go of waiting.splice(0)) go()
    },
  }
}
