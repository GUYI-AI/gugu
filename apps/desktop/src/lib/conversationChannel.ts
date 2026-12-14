import type { ImMessageWrite } from '../session/shared/core/im-messages'
import { chatChannel, userChannel } from './chatChannelNames'
import { messageFromChannelRow, type ChannelMessage } from './channelMessageRow'
import type { Channels } from './connection/channels'
import type { Clock } from './connection/clock'
import type { Link } from './connection/link'
import { rendererLogger } from './log'
import { readRosterSeats, type RosterSeat } from './sync/rosterSeats'

/**
 * @@@conversation-channel — an open conversation kept current by its own channel `chat:<id>` (delivery contract §3.4).
 *
 * - `message {ev, row}`: a new message or any change of one (edit, recall, deletion, reaction, receipt, block, file
 *   state), the row as the transaction left it. `hidden {ev, seq}`: a whisper this reader may not see on the channel; it
 *   only advances the number (its content, for the two people it is between, comes on user:).
 * - `read {user_id, last_read_seq}`: a member's read position. `room {kind, v}`: room information of that kind moved
 *   to version v.
 *
 * Every `message` and `hidden` takes the conversation's next `ev`, in commit order. The reader holds the number it is
 * current through: from the open (open_chat answers it), then each event one past it. A number further on is a gap,
 * filled by events_since; past its limit the conversation is opened again. Reads and room versions carry no ev.
 */
export const ROOM_KINDS = ['roster', 'settings', 'tasks', 'announcements'] as const
export type RoomKind = (typeof ROOM_KINDS)[number]
export type RoomVersions = Record<RoomKind, number>
export type NumberedEvent =
  | { kind: 'message'; ev: number; message: ChannelMessage }
  | { kind: 'hidden'; ev: number; seq: number }
type ConversationEvent = NumberedEvent
  | { kind: 'read'; user_id: string; last_read_seq: number }
  | { kind: 'room'; room: RoomKind; v: number; seats?: RosterSeat[] }

/** How long the first rows of a send wait for the rest of it (one transaction's rows come milliseconds apart). */
export const SEND_HOLD_MS = 300
/**
 * @@@behind - how long a conversation whose list knows a newer message than it landed waits for that message on its own
 * channel before asking once what it missed (events_since from the number it holds). The list hears it on another
 * channel (a group's head, my user channel); on mac1 the two came in the same moment (median 0 ms), at times 170–215 ms
 * apart. That is no bound on how late a device's channel may be: past the grace it only asks, and an answer with nothing
 * new is no error.
 */
export const BEHIND_GRACE_MS = 1_000
/** The message seq a numbered event carries (@@@behind). */
const seqOf = (event: NumberedEvent): number => event.kind === 'message' ? event.message.seq : event.seq
/** The newest message an open's answer is as of; -1 when it does not say. */
const latestOf = (opened: { latestSeq?: number }): number => opened.latestSeq ?? -1
class OlderAnswer extends Error {}
/** What an open's answer replays at most (reads and room events that came while it was out); past it, it is read again. */
const EARLY_LIMIT = 1_000
const log = rendererLogger('chat/conversation-channel')

export function requireConversationRecord(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} is malformed`)
  return value as Record<string, unknown>
}

export function requireConversationCount(raw: Record<string, unknown>, field: string, what: string): number {
  const value = raw[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${what} requires a numeric ${field}`)
  return value
}

/** One event of `chat:<id>`, or one event of events_since's answer (the same shapes, its name in `event`). */
export function readConversationEvent(chatId: string, event: string, payload: unknown, viewerId: string): ConversationEvent {
  const what = `conversation channel ${event}`
  const raw = requireConversationRecord(payload, `${what} payload`)
  switch (event) {
    case 'message': {
      const message = messageFromChannelRow(raw.row, viewerId)
      if (message.chat_id !== chatId) throw new Error(`${what} belongs to another conversation`)
      if (message.ev !== requireConversationCount(raw, 'ev', what)) throw new Error(`${what} ev differs from its row's`)
      return { kind: 'message', ev: message.ev, message }
    }
    case 'hidden':
      return { kind: 'hidden', ev: requireConversationCount(raw, 'ev', what), seq: requireConversationCount(raw, 'seq', what) }
    case 'read': {
      if (typeof raw.user_id !== 'string' || !raw.user_id) throw new Error(`${what} requires user_id`)
      return { kind: 'read', user_id: raw.user_id, last_read_seq: requireConversationCount(raw, 'last_read_seq', what) }
    }
    case 'room': {
      if (!(ROOM_KINDS as readonly unknown[]).includes(raw.kind)) throw new Error(`${what} has an unknown kind: ${String(raw.kind)}`)
      const v = requireConversationCount(raw, 'v', what)
      return raw.kind === 'roster' && raw.seats !== undefined ? { kind: 'room', room: 'roster', v, seats: readRosterSeats(raw.seats, what) } : { kind: 'room', room: raw.kind as RoomKind, v }
    }
    default:
      throw new Error(`unknown conversation channel event: ${event}`)
  }
}

type ConversationPorts = {
  /**
   * Read the conversation once (open_chat), landing its rows; resolves to the number and room versions it is as of.
   * `roster`: the version it must be as of (@@@roster-floor); an older one is not taken.
   */
  open: (roster: number) => Promise<{ ev: number; room: RoomVersions; latestSeq?: number }>
  /**
   * The last open's members and reads are who sits now: said only once it is caught up (@@@caught-up). One behind what
   * is known lands its rows only, and no membership it cannot confirm is drawn.
   */
  take?: () => void
  /** The newest roster version the account has of it, with the window closed too and across a sign-in (rosterVersion). */
  floor?: () => number
  /** Settles once the account's store is open, so `floor` says what it holds (its rosters restored, its events bound). */
  ready?: () => Promise<unknown>
  /** Land events from just after `from` through `to`, gapless, in order. */
  land: (span: { from: number; to: number; events: readonly NumberedEvent[] }) => Promise<void>
  /** A topic's group (its source), if known when it is attached (@@@head-gaps). */
  group?: () => string | null
  /** The numbered events after `ev` (events_since); `truncated` when there are more than it gives. */
  eventsSince: (ev: number) => Promise<{ events: NumberedEvent[]; truncated: boolean; room?: RoomVersions }>
  read: (userId: string, lastReadSeq: number) => void
  /**
   * Room information of this kind moved past what the open read (to `v`). A roster with `seats` is the whole change from
   * the version before; a roster without them is not known here and the conversation is being opened again. `covered`:
   * seats of an event the last open's answer already has, said after it in the order they came.
   */
  room: (kind: RoomKind, v: number, seats?: readonly RosterSeat[], covered?: true) => void
  /** Something outside the contract or a failed read: said loudly; the conversation is opened again on its next use. */
  failed: (error: unknown) => void
  /** It is current again (@@@current): what asks for that may go now. */
  current: () => void
}

/** The connection this document has, as far as a conversation uses it. */
export type ConversationConnection = Pick<Channels, 'listen' | 'stands' | 'onSettled'> & { link: Pick<Link, 'onLook' | 'breaks'>; clock: Clock }

type Attached = {
  held: () => number | null; isCurrent: () => boolean; opened: Promise<void>; roster: () => number | null
  reopen: () => Promise<boolean> | undefined; refused: (error: unknown, most?: number) => void; resume: () => void; behind: (seq: number) => void
  gapped: (viewerId: string, groupId: string) => void
  grouped: (groupId: string) => void
}
/** Each attached conversation, by viewer and chat. */
const attached = new Map<string, Attached>()
const entryOf = (viewerId: string, chatId: string) => attached.get(`${viewerId}:${chatId}`)
/** Every event of the conversation up to this number is in the store; null when its channel is not attached and open. */
export const heldConversationEv = (viewerId: string, chatId: string): number | null => entryOf(viewerId, chatId)?.held() ?? null
/** The roster version its members and reads are as of (what came while an open is out waits unapplied); null: none yet. */
export const conversationRoster = (viewerId: string, chatId: string): number | null => entryOf(viewerId, chatId)?.roster() ?? null
/** @@@current - it was read since its channel last stood, and the channel stands: what is stored of it is all there is. */
export const isConversationCurrent = (viewerId: string, chatId: string): boolean => entryOf(viewerId, chatId)?.isCurrent() ?? false
/** Settles when an attached conversation's first open has answered (or failed, or it was stopped); at once if not attached. */
export const conversationOpened = (viewerId: string, chatId: string): Promise<void> => entryOf(viewerId, chatId)?.opened ?? Promise.resolve()
/** After the first open settles, restore a failed subscribed cursor; other refreshes keep their page read. */
export const reopenConversation = (viewerId: string, chatId: string): Promise<boolean> | undefined => entryOf(viewerId, chatId)?.reopen()
/** Its list knows a message as new as `seq` (@@@behind): a current conversation that has not landed it reads what it missed. */
export const conversationBehind = (viewerId: string, chatId: string, seq: number): void => entryOf(viewerId, chatId)?.behind(seq)
/**
 * @@@head-gaps - a topic's messages are told on its own channel and on its group's head channel. A gap in the head
 * channel may have hidden one the topic's channel lost too, with no seq to say which. Gaps are counted in this process;
 * a topic read is sent at the count then. A topic whose group's last gap is newer than its last read sent owes one
 * read (events_since from the number it holds): when the gap comes, or when its group becomes known. A topic's group is
 * kept by its attached line alone; each group's last gap as long as its account (a line still learning its group needs it).
 */
let headGaps = 0
const lastGaps = new Map<string, number>()
export function noteHeadGap(viewerId: string, groupId: string): void {
  lastGaps.set(`${viewerId}:${groupId}`, headGaps += 1)
  for (const entry of attached.values()) entry.gapped(viewerId, groupId)
}
/** The account's list stopped: its gaps go with it. */
export function forgetHeadGaps(viewerId: string): void {
  for (const key of [...lastGaps.keys()]) if (key.startsWith(`${viewerId}:`)) lastGaps.delete(key)
  if (opening?.viewerId === viewerId) opening = null
}
/** A link read a topic, by its public id perhaps, and opens it: the line it opens takes its group, once (one slot). */
let opening: { viewerId: string; chatId: string; groupId: string } | null = null
export function noteOpeningGroup(viewerId: string, chatId: string, groupId: string): void {
  const entry = entryOf(viewerId, chatId)
  if (entry) entry.grouped(groupId)
  else opening = { viewerId, chatId, groupId }
}
/** An attached topic's group (its source), learned after it was attached: a read of the topic says it. */
export const noteConversationGroup = (viewerId: string, chatId: string, groupId: string): void => entryOf(viewerId, chatId)?.grouped(groupId)
/** @@@refused-event — something about this conversation was outside the contract: an open one is no longer current. */
export const refuseConversation = (viewerId: string, chatId: string, error: unknown, most?: number): void => entryOf(viewerId, chatId)?.refused(error, most)
/** A conversation given up on (`refuseConversation` with `most`) is read again: what it lacked can be stored now. */
const resumeConversation = (viewerId: string, chatId: string): void => entryOf(viewerId, chatId)?.resume()

/**
 * Subscribe `chat:<id>` and keep the conversation as the server has it (SPEC §2.2). It is read when it is opened and when
 * the link is back, without waiting for its channel, and once more when the joins are answered, if it was not read since
 * its channel stood: what was said in between was told to nobody. With a number held a read is events_since; with none
 * (not opened yet, or a failed read dropped it) it is open_chat. What fails goes on the one retry clock.
 */
export function attachConversationChannel(chatId: string, viewerId: string, at: ConversationConnection,
  ports: ConversationPorts): { stop: () => void; reopen: () => void } {
  let stopped = false
  const key = `${viewerId}:${chatId}`
  /** Opens left on the clock for a conversation whose copies the store would not take (`refused` with `most`); null: no limit. */
  let rereads: number | null = null
  /** When its own traffic last had it opened while given up (rereads 0). */
  let triedOnTraffic = -Infinity
  let held: number | null = null
  /** @@@behind: the newest message seq its reads and events brought, the newest its list knows of, the one its wait is for. */
  let landedSeq = -1, wanted = -1, armedFor = -1
  let behindTimer: ReturnType<typeof setTimeout> | null = null
  let rooms: RoomVersions | null = null
  /** The roster version the members drawn are as of: an answer taken, then each seat event applied on it (@@@seed-seat). */
  let seated: number | null = null
  /** @@@current. The read that will make it so while that is out. */
  let current: boolean | Promise<void> = false
  const pending = new Map<number, NumberedEvent>()
  // @@@roster-delta - who sits in it and how far each has read, in the order the channel said it. While an open is out
  // (the first, or one reading a roster gap) neither is known as of now: what comes meanwhile is kept in order and replayed
  // on its answer. A roster event the answer already covers only puts its seats back as the answer has them.
  let answering = true
  let early: Array<{ read: [string, number] } | { room: RoomKind; v: number; seats?: RosterSeat[] }> = []
  /** More came while it was out than is kept: the answer is read again instead of replaying a part of it. */
  let overflowed = false
  /** The newest roster version heard and not applied (a skipped one, or one dropped past the bound). */
  let lacking = -1
  /** What came is dropped unread: the rosters among it are owed by the next answer, and said so the account keeps that. */
  const drop = (said: typeof early) => { for (const one of said) if ('room' in one && one.room === 'roster') owe(one.v) }
  const keep = (said: (typeof early)[number]) => {
    if (early.length < EARLY_LIMIT) early.push(said)
    else { drop([...early, said]); early = []; overflowed = true }
  }
  let work: Promise<void> = Promise.resolve()
  let settleOpened = () => {}
  const opened = new Promise<void>(resolve => { settleOpened = resolve })
  const topic = chatChannel(chatId), retryKey = `conversation:${chatId}`
  const serial = (step: () => Promise<void>) => {
    work = work.then(() => (stopped ? undefined : step())).catch((error: unknown) => {
      settleOpened()
      if (stopped) return
      held = null
      if (current === true) current = false
      pending.clear()
      // An answer older than a roster already heard is no failure of the conversation: it is read again on the clock.
      if (error instanceof OlderAnswer) log.warn({ chatId, roster: error.message }, 'an open answered from before a roster it had heard')
      else ports.failed(error)
      if (rereads === 0) {
        // Its copies are not stored and its opens fail too (the store is gone): no more opens on the clock until resumed.
        at.clock.done(retryKey)
        log.error({ chatId, error: String(error) }, 'conversation re-reads given up until a copy of it is stored')
        return
      }
      at.clock.failed(retryKey, () => { if (rereads !== null) rereads -= 1; void read() })
    })
    return work
  }

  /**
   * @@@caught-up - the one condition on which what came while an open was out is let go (reads, the line current): this
   * answer and the seats that follow on from it in order reach every roster version known, the line's (heard and not
   * applied, or kept since) and the account's (rosterVersion), as of now.
   */
  const caughtUp = (said: typeof early): 'yes' | 'older' | 'gap' => {
    let reach = rooms!.roster, queued = -1
    for (const one of said) {
      if (!('room' in one) || one.room !== 'roster') continue
      if (one.seats && one.v === reach + 1) reach = one.v
      queued = Math.max(queued, one.v)
    }
    // Behind what was known apart from this open (heard before, or the account's): older, read again on the clock. Behind
    // only a roster that came while it was out: a gap, read again now, as a gap met live is.
    return reach < Math.max(lacking, ports.floor?.() ?? -1) ? 'older' : reach < queued ? 'gap' : 'yes'
  }
  /** A version said by what reads it (events_since) and not applied: owed by the next answer, and said to the account. */
  const owe = (v: number) => {
    if (v <= Math.max(rooms?.roster ?? -1, lacking)) return
    lacking = v
    ports.room('roster', v, undefined)
  }

  const open = async () => {
    answering = true
    await ports.ready?.()
    // @@@roster-floor - an answer is taken only as of a roster no older than any this line applied or heard and could not
    // apply, nor any the account has of it (its roster cell: what an earlier line, the head channel or a stored read had).
    const atLeast = Math.max(rooms?.roster ?? -1, lacking, ports.floor?.() ?? -1)
    sent()
    const opened = await ports.open(atLeast)
    if (stopped) return
    if (opened.room.roster < atLeast) throw new OlderAnswer(`${opened.room.roster} < ${atLeast}`)
    held = opened.ev
    landed(latestOf(opened))
    rooms = { ...opened.room }
    answering = false
    for (const ev of [...pending.keys()]) if (ev <= opened.ev) pending.delete(ev)
    const said = early
    early = []
    if (overflowed) { drop(said); overflowed = false; answering = true; void reopen() }
    else if (caughtUp(said) !== 'yes') {
      // Not caught up: its rows stand, not its members and reads; what came stays kept, and it is read again.
      early = said
      answering = true
      if (caughtUp(said) === 'older') throw new OlderAnswer(`${rooms.roster} behind what is known`)
      for (const one of said) if ('room' in one && one.room === 'roster') owe(one.v)
      void reopen()
    } else {
      ports.take?.()
      seated = rooms.roster
      for (const [i, one] of said.entries()) {
        if (answering) { early = said.slice(i); break } // a roster it could not carry on from after all: the rest waits
        if ('read' in one) ports.read(...one.read)
        else if (one.room === 'roster' && one.v <= rooms.roster) { if (one.seats) ports.room('roster', one.v, one.seats, true) }
        else noteRoom(one.room, one.v, one.seats)
      }
    }
    settleOpened()
    await drain()
  }

  // A send's rows are written in one transaction but carried as one event each: landed one by one, a reader would draw
  // the first file alone and then redraw the album as the rest came. Its first members wait for the rest, which come
  // right behind them; a send written in parts, or a change to one of its rows, waits at most this long.
  let sendHeldSince: number | null = null
  let sendTimer: ReturnType<typeof setTimeout> | null = null
  const sendHold = (run: readonly NumberedEvent[]): number => {
    if (run.length === 0 || (sendHeldSince !== null && Date.now() - sendHeldSince >= SEND_HOLD_MS)) return 0
    const last = run[run.length - 1]!
    const group = last.kind === 'message' ? last.message.message?.send_group_id : null
    const size = last.kind === 'message' ? last.message.message?.send_group_size ?? 0 : 0
    if (!group || size < 2) return 0
    const ofSend = (event: NumberedEvent) => event.kind === 'message' && event.message.message?.send_group_id === group
    if (run.filter(ofSend).length >= size) return 0
    let tail = 0
    while (tail < run.length && ofSend(run[run.length - 1 - tail]!)) tail++
    return tail
  }
  /** Cuts the run's trailing members of an incomplete send off; true while they wait. */
  const holdSendTail = (run: NumberedEvent[]): boolean => {
    const waiting = sendHold(run)
    if (waiting === 0) {
      sendHeldSince = null
      if (sendTimer !== null) clearTimeout(sendTimer)
      sendTimer = null
      return false
    }
    sendHeldSince ??= Date.now()
    sendTimer ??= setTimeout(() => { sendTimer = null; if (!stopped) void serial(drain) }, SEND_HOLD_MS)
    run.splice(run.length - waiting)
    return true
  }

  /** Land the run of events one past `held`; a gap is read with events_since, past its limit the conversation reopens. */
  const drain = async () => {
    let filled = false
    while (!stopped && held !== null && pending.size > 0) {
      const run: NumberedEvent[] = []
      for (let next = held + 1; pending.has(next); next++) run.push(pending.get(next)!)
      const holding = holdSendTail(run)
      if (run.length > 0) {
        const from = held
        const to = run[run.length - 1]!.ev
        for (const event of run) pending.delete(event.ev)
        await ports.land({ from, to, events: run })
        held = to
        landed(Math.max(...run.map(seqOf)))
        filled = false
        if (holding) return
        continue
      }
      if (holding) return
      for (const ev of [...pending.keys()]) if (ev <= held) pending.delete(ev)
      if (pending.size === 0) break
      if (filled) throw new Error(`conversation ${chatId} still has a gap after ${held} once events_since answered`)
      sent()
      const since = await ports.eventsSince(held)
      if (stopped) return
      if (since.truncated) { if (since.room) owe(since.room.roster); pending.clear(); held = null; await open(); return }
      for (const event of since.events) if (event.ev > held && !pending.has(event.ev)) pending.set(event.ev, event)
      heardRooms(since.room)
      filled = true
    }
  }

  // Each roster event is one version past the last, with the seats that changed: applied as it comes. A skipped version
  // or one without seats (too many to carry) is read once; its answer is the next base, and what came since goes after it.
  const noteRoom = (room: RoomKind, v: number, seats?: RosterSeat[]) => {
    if (answering || !rooms) { keep({ room, v, seats }); return }
    if (v <= rooms[room]) return
    if (room === 'roster' && (!seats || v !== rooms.roster + 1)) { answering = true; lacking = Math.max(lacking, v); ports.room(room, v, undefined); void reopen(); return }
    rooms[room] = v
    if (room === 'roster') seated = v
    ports.room(room, v, seats)
  }

  // Room events carry no number: what moved while events were missed is known only from the versions events_since answers.
  const heardRooms = (room?: RoomVersions) => { if (room) for (const kind of ROOM_KINDS) noteRoom(kind, room[kind]) }

  const onEvent = (name: string, payload: unknown) => {
    if (stopped) return
    onTraffic()
    let event: ConversationEvent
    try { event = readConversationEvent(chatId, name, payload, viewerId) } catch (error) {
      log.error({ chatId, event: name, error: String(error) }, 'conversation channel event rejected')
      refused(error)
      return
    }
    if (event.kind === 'read') {
      if (event.user_id === viewerId) return
      if (answering) keep({ read: [event.user_id, event.last_read_seq] })
      else ports.read(event.user_id, event.last_read_seq)
      return
    }
    if (event.kind === 'room') { noteRoom(event.room, event.v, event.seats); return }
    if (held !== null && event.ev <= held) return
    pending.set(event.ev, event)
    if (held !== null) void serial(drain)
  }

  /** Bring it current from the number held. */
  const catchUp = async () => {
    if (held === null) { await open(); return }
    sent()
    const since = await ports.eventsSince(held)
    if (stopped || held === null) return
    if (since.truncated) { if (since.room) owe(since.room.roster); pending.clear(); held = null; await open(); return }
    heardRooms(since.room)
    for (const event of since.events) if (event.ev > held && !pending.has(event.ev)) pending.set(event.ev, event)
    await drain()
  }
  /** Asked for and not yet out: whoever asks for a read now means that one. `anew`: it is to be open_chat. */
  let next: Promise<void> | null = null
  let anew = false
  /** A read is out, sent at this break of the link: it is what a return would read. */
  let out: number | null = null
  function read(): Promise<void> {
    const run: Promise<void> = next ?? serial(async () => {
      next = null
      if (anew) { anew = false; pending.clear(); held = null }
      out = at.link.breaks()
      await catchUp().finally(() => { out = null })
      rereads = null
      at.clock.done(retryKey)
      if (current !== run) return
      current = true
      ports.current()
      arm()
    })
    next = run
    current = at.stands(topic) && run
    return run
  }
  const reopen = () => { anew = true; return read() }
  // @@@behind - its list knows a newer message than it landed. A current line waits BEHIND_GRACE_MS for it on its own
  // channel, then reads from the number it holds. A newer hint does not move the deadline (a silent channel is still
  // asked); landing the seq that started the wait retires it, and one still missing starts the next. One not current
  // keeps the newest hint and compares it once it is current. Whatever the read brings, the seq asked about counts as
  // answered: a message the list counts and this channel never carries is not asked again.
  function arm() {
    if (behindTimer !== null) clearTimeout(behindTimer)
    behindTimer = null
    if (stopped || current !== true || wanted <= landedSeq) return
    armedFor = wanted
    behindTimer = setTimeout(() => {
      behindTimer = null
      if (stopped || current !== true || wanted <= landedSeq) return
      const asked = wanted
      void serial(async () => { await catchUp(); landed(asked) })
    }, BEHIND_GRACE_MS)
  }
  function landed(seq: number) {
    landedSeq = Math.max(landedSeq, seq)
    if (behindTimer !== null && landedSeq >= armedFor) arm()
  }
  const behind = (seq: number) => {
    if (stopped || seq <= Math.max(landedSeq, wanted)) return
    onTraffic()
    wanted = seq
    if (behindTimer === null) arm()
  }
  // @@@head-gaps: its group, and the gap count when its last read was sent. A read owed goes on the serial chain once; at its
  // turn it reads only if still owed (a read sent meanwhile may have covered the gap).
  let group = ports.group?.() ?? null, sentAt = headGaps, queued = false
  if (opening?.viewerId === viewerId && opening.chatId === chatId) { group ??= opening.groupId; opening = null }
  const sent = () => { sentAt = headGaps }
  const owes = () => group !== null && (lastGaps.get(`${viewerId}:${group}`) ?? 0) > sentAt
  const owed = () => {
    if (stopped || queued || !owes()) return
    queued = true
    void serial(async () => { queued = false; if (owes()) await catchUp() })
  }
  // @@@refused-event — what it carried is not in the store: the number held no longer says it is current. As a failed
  // read: the number is dropped and the conversation is opened again on the clock.
  // `most`: a copy of it the store would not take. It is read again on the clock at most that many times, however often
  // copies are refused, until an open succeeds or it is resumed.
  const refused = (error: unknown, most?: number) => {
    if (most !== undefined) {
      if (rereads === 0) return
      rereads ??= most
    }
    void serial(() => Promise.reject(error))
  }
  const resume = () => {
    if (rereads !== 0) return
    rereads = null
    void read()
  }
  // Given up on, it still hears its own messages: each is a chance the store is back. One open for them, at most once a
  // clock's longest step, and none while nothing comes (the clock stays still).
  const onTraffic = () => {
    if (rereads !== 0 || Date.now() - triedOnTraffic < TRAFFIC_TRY_MS) return
    triedOnTraffic = Date.now()
    void read()
  }
  const entry: Attached = { held: () => held, isCurrent: () => current === true, opened, refused, resume, behind,
    gapped: (viewer, groupId) => { if (viewer === viewerId && groupId === group) owed() },
    grouped: (groupId) => { group = groupId; owed() },
    roster: () => seated, reopen: () => at.stands(topic)
    ? opened.then(() => held === null ? read().then(() => true) : false) : undefined }
  attached.set(key, entry)
  const stops = [
    at.listen(topic, '*', (payload, event) => onEvent(event, payload), (state) => { if (state === 'fell') current = false }),
    at.link.onLook(() => { if (out !== at.link.breaks()) void read() }),
    at.onSettled((topics) => { if (topics.includes(topic) && at.stands(topic) && !current) void read() }),
  ]
  // A person asked for it: it goes whatever is known of the link (@@@asked-for).
  void read()
  return {
    stop: () => {
      stopped = true
      at.clock.done(retryKey)
      if (sendTimer !== null) clearTimeout(sendTimer)
      if (behindTimer !== null) clearTimeout(behindTimer)
      for (const stop of stops) stop()
      settleOpened()
      if (attached.get(key) === entry) attached.delete(key)
    },
    /** What its events do not carry changed (what I may see of it, who sits in it): open it again from what it holds. */
    reopen,
  }
}

/** A message's store writes: present, or gone (deleted on the server). */
export function channelMessageWrite(message: ChannelMessage): ImMessageWrite {
  return message.message ? { type: 'put', message: message.message } : { type: 'delete', chatId: message.chat_id, id: message.id }
}

/**
 * @@@my-copies — what reaches only me on `user:<me>` about a message's content: a whisper to me (`call` with its row)
 * and a whisper I sent (`sent` with its row) — their conversation's channel carries only `hidden` — and which of my
 * agents sent a message for me (`sent` with `agent_sender`, @@@mine-overlay). Each is a store write whether or not the
 * conversation is open; an open one shows it from its window.
 */
export function readMyCopy(event: string, payload: unknown, viewerId: string): ImMessageWrite[] {
  const what = `user channel ${event}`
  const raw = requireConversationRecord(payload, `${what} payload`)
  if (event === 'call' || (event === 'sent' && raw.row !== undefined)) {
    const row = requireConversationRecord(raw.row, `${what} row payload`)
    if (row.is_whisper !== true) return []
    const message = messageFromChannelRow(row, viewerId)
    return [channelMessageWrite(message)]
  }
  if (event === 'sent') {
    const sender = requireConversationRecord(raw.agent_sender, `${what} agent_sender payload`)
    if (typeof sender.name !== 'string' || !sender.name) throw new Error(`${what} agent_sender requires a name`)
    if (typeof raw.chat_id !== 'string' || typeof raw.message_id !== 'string') throw new Error(`${what} requires chat_id and message_id`)
    return [{ type: 'agentSender', chatId: raw.chat_id, id: raw.message_id,
      agent_sender: { id: typeof sender.id === 'string' ? sender.id : null, name: sender.name } }]
  }
  return []
}

/** Opens on the clock for a conversation a copy of which the store would not take, before it waits to be resumed. */
export const COPY_REREADS = 3
/** How often a conversation given up on may be opened by its own traffic: the retry clock's longest step (READ_STEPS_MS). */
const TRAFFIC_TRY_MS = 30_000

export function attachMyCopies(viewerId: string, listen: Channels['listen'],
  ingest: (writes: ImMessageWrite[]) => Promise<unknown>): () => void {
  const stops = (['call', 'sent'] as const).map(name => listen(userChannel(viewerId), name, (payload) => {
    let writes: ImMessageWrite[]
    try { writes = readMyCopy(name, payload, viewerId) } catch (error) {
      log.error({ event: name, error: String(error) }, 'user channel copy rejected')
      // @@@refused-event — the copy is not in the store: an open conversation it names is opened again; one not open
      // reads its newest page when it is.
      const chatId = payload && typeof payload === 'object' ? (payload as { chat_id?: unknown }).chat_id : undefined
      if (typeof chatId === 'string') refuseConversation(viewerId, chatId, error)
      return
    }
    // A copy the store could not take (its storage was gone) is not there either: the conversation it names is read again,
    // as a refused copy's is, COPY_REREADS times at most while its opens fail too. A copy of it the store takes resumes it.
    if (!writes.length) return
    const chatIds = [...new Set(writes.map(write => write.type === 'put' ? write.message.chat_id : (write as { chatId: string }).chatId))]
    void ingest(writes).then(() => { for (const chatId of chatIds) resumeConversation(viewerId, chatId) }, (error: unknown) => {
      log.error({ event: name, error: String(error) }, 'user channel copy not stored')
      for (const chatId of chatIds) refuseConversation(viewerId, chatId, error, COPY_REREADS)
    })
  }))
  return () => { for (const stop of stops) stop() }
}
