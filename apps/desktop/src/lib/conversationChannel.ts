import type { ImMessageWrite } from '../session/shared/core/im-messages'
import { chatChannel, userChannel } from './chatChannelNames'
import { messageFromChannelRow, type ChannelMessage } from './channelMessageRow'
import type { TopicPort } from './listChannels'
import { rendererLogger } from './log'
import { createReadClock } from './connection/readClock'
import { currentLink, onBack, onWave } from './connection/connectionOwner'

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
  | { kind: 'room'; room: RoomKind; v: number }

const CHAT_EVENTS = ['message', 'hidden', 'read', 'room'] as const
/** How long the first rows of a send wait for the rest of it (one transaction's rows come milliseconds apart). */
export const SEND_HOLD_MS = 300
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
      return { kind: 'room', room: raw.kind as RoomKind, v: requireConversationCount(raw, 'v', what) }
    }
    default:
      throw new Error(`unknown conversation channel event: ${event}`)
  }
}

type ConversationPorts = {
  /** Read the conversation once (open_chat), landing what it answers; resolves to the number and room versions it is as of. */
  open: () => Promise<{ ev: number; room: RoomVersions }>
  /** Land events from just after `from` through `to`, gapless, in order. */
  land: (span: { from: number; to: number; events: readonly NumberedEvent[] }) => Promise<void>
  /** The numbered events after `ev` (events_since); `truncated` when there are more than it gives. */
  eventsSince: (ev: number) => Promise<{ events: NumberedEvent[]; truncated: boolean }>
  read: (userId: string, lastReadSeq: number) => void
  /** Room information of this kind moved past what the open read (to `v`): read it again. */
  room: (kind: RoomKind, v: number) => void
  /** Something outside the contract or a failed read: said loudly; the conversation is opened again on its next use. */
  failed: (error: unknown) => void
  /** The app came back (the connection owner's @@@back); returns the stop. */
  wake: (listener: () => void) => () => void
  /** A wave of joins holding this topic was answered (the connection owner's @@@wave); returns the stop. */
  answered: (topic: string, listener: () => void) => () => void
  /** The link is down: nothing on the sync path reads (a read asked for waits for the return). */
  linkDown: () => boolean
}

/**
 * Subscribe `chat:<id>` and keep the conversation current, at the list's two moments: the conversation is read once a
 * wave holding its channel is answered (@@@wave), or earlier when the app comes back (@@@back), and its events are
 * numbered from what that read answered. What the channel missed is read with events_since from the number held: on
 * coming back, without waiting behind every other channel's join, and once more when the wave is answered. With no
 * number held (not opened yet, or a failed read dropped it), coming back opens the conversation instead of waiting.
 */
/**
 * The list's two moments (SPEC §2.2), as a conversation's ports: the app coming back (@@@back), when it reads beside the
 * joins, and a wave of joins holding its channel answered (@@@wave), when it reads what came between.
 */
export const LIST_MOMENTS: Pick<ConversationPorts, 'wake' | 'answered' | 'linkDown'> = {
  wake: onBack,
  answered: (topic, listener) => onWave((joined) => { if (joined.includes(topic)) listener() }),
  linkDown: () => currentLink() === 'down',
}

/** Each attached conversation, by viewer and chat: the number its events are applied through (null: not opened yet). */
const attached = new Map<string, { held: () => number | null; opened: Promise<void>; reopen: () => Promise<boolean> | undefined; refused: (error: unknown) => void }>()
/** Every event of the conversation up to this number is in the store; null when its channel is not attached and open. */
export const heldConversationEv = (viewerId: string, chatId: string): number | null => attached.get(`${viewerId}:${chatId}`)?.held() ?? null
/** Settles when an attached conversation's first open has answered (or failed, or it was stopped); at once if not attached. */
export const conversationOpened = (viewerId: string, chatId: string): Promise<void> => attached.get(`${viewerId}:${chatId}`)?.opened ?? Promise.resolve()
/** After the first open settles, restore a failed subscribed cursor; other refreshes keep their page read. */
export const reopenConversation = (viewerId: string, chatId: string): Promise<boolean> | undefined => attached.get(`${viewerId}:${chatId}`)?.reopen()
/** @@@refused-event — something about this conversation was outside the contract: an open one is no longer current. */
export const refuseConversation = (viewerId: string, chatId: string, error: unknown): void => attached.get(`${viewerId}:${chatId}`)?.refused(error)

export function attachConversationChannel<Handle>(chatId: string, viewerId: string, topics: TopicPort<Handle>,
  ports: ConversationPorts): { stop: () => void; reopen: () => void } {
  let stopped = false
  let held: number | null = null
  let rooms: RoomVersions | null = null
  const pending = new Map<number, NumberedEvent>()
  const earlyRooms: Array<{ room: RoomKind; v: number }> = []
  let work: Promise<void> = Promise.resolve()
  let settleOpened = () => {}
  const opened = new Promise<void>(resolve => { settleOpened = resolve })
  // @@@read-clock — a failed read of this conversation goes on its clock (1/2/5/10/30 s); the link coming back or the
  // channel standing clears it and reads at once. An event arriving meanwhile does not read it again.
  const clock = createReadClock<string>(() => { if (!stopped) void refresh() })
  const serial = (step: () => Promise<void>) => {
    work = work.then(() => (stopped ? undefined : step())).catch((error: unknown) => {
      settleOpened()
      if (stopped) return
      held = null
      pending.clear()
      ports.failed(error)
      clock.failed(chatId)
    })
    return work
  }

  const open = async () => {
    const opened = await ports.open()
    if (stopped) return
    held = opened.ev
    rooms = { ...opened.room }
    for (const ev of [...pending.keys()]) if (ev <= opened.ev) pending.delete(ev)
    for (const early of earlyRooms.splice(0)) noteRoom(early.room, early.v)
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
        filled = false
        if (holding) return
        continue
      }
      if (holding) return
      for (const ev of [...pending.keys()]) if (ev <= held) pending.delete(ev)
      if (pending.size === 0) break
      if (filled) throw new Error(`conversation ${chatId} still has a gap after ${held} once events_since answered`)
      const since = await ports.eventsSince(held)
      if (stopped) return
      if (since.truncated) { pending.clear(); held = null; await open(); return }
      for (const event of since.events) if (event.ev > held && !pending.has(event.ev)) pending.set(event.ev, event)
      filled = true
    }
  }

  const noteRoom = (room: RoomKind, v: number) => {
    if (!rooms) { earlyRooms.push({ room, v }); return }
    if (v <= rooms[room]) return
    rooms[room] = v
    ports.room(room, v)
  }

  const onEvent = (name: string, payload: unknown) => {
    if (stopped) return
    let event: ConversationEvent
    try { event = readConversationEvent(chatId, name, payload, viewerId) } catch (error) {
      log.error({ chatId, event: name, error: String(error) }, 'conversation channel event rejected')
      refused(error)
      return
    }
    if (event.kind === 'read') { if (event.user_id !== viewerId) ports.read(event.user_id, event.last_read_seq); return }
    if (event.kind === 'room') { noteRoom(event.room, event.v); return }
    if (held !== null && event.ev <= held) return
    pending.set(event.ev, event)
    if (held !== null && !clock.waiting(chatId)) serial(drain)
  }

  let subscribedOnce = false
  const key = `${viewerId}:${chatId}`
  const reopen = () => subscribedOnce ? serial(async () => { pending.clear(); held = null; await open() }) : Promise.resolve()
  // @@@refused-event — what it carried is not in the store: the number held no longer says it is current. As a failed
  // read: the number is dropped and the conversation is opened again on its clock.
  const refused = (error: unknown) => { void serial(() => Promise.reject(error)) }
  const entry = { held: () => held, opened, reopen: () => subscribedOnce
    ? opened.then(() => held === null ? reopen().then(() => true) : false) : undefined, refused }
  attached.set(key, entry)
  /**
   * Bring the conversation current: read it from the number held (what the channel carried while it was down), or open
   * it when nothing is held — not opened yet, or a failed read dropped the number. Both the link coming back and the
   * channel standing call this, whichever comes first; the second finds the number held and reads only what came between.
   */
  const refresh = () => serial(async () => {
    if (held === null) { await open(); clock.answered(chatId); return }
    const since = await ports.eventsSince(held)
    if (stopped || held === null) return
    if (since.truncated) { pending.clear(); held = null; await open(); return }
    for (const event of since.events) if (event.ev > held && !pending.has(event.ev)) pending.set(event.ev, event)
    await drain()
    clock.answered(chatId)
  })
  /**
   * A return — the app back (@@@back), or a wave holding this channel answered (@@@wave), the same two moments the list
   * reads at: the clock starts over and the conversation reads now.
   */
  const back = () => { if (stopped) return; clock.forget(chatId); void refresh() }
  const stopWake = ports.wake(back)
  const topic = chatChannel(chatId)
  const stopWave = ports.answered(topic, () => {
    if (stopped) return
    subscribedOnce = true
    back()
  })
  const handles = CHAT_EVENTS.map(name => topics.subscribe(topic, name, payload => onEvent(name, payload), { onSubscribed: () => undefined }))
  // SPEC §2.2: opening the conversation is a read a person asked for: it goes out now, beside its join, not behind a wave
  // of other joins in flight (at 1,000 channels that is seconds); the wave holding its channel reads what came between.
  if (!ports.linkDown()) back()
  return {
    stop: () => {
      stopped = true
      clock.stop()
      if (sendTimer !== null) clearTimeout(sendTimer)
      stopWake()
      stopWave()
      settleOpened()
      if (attached.get(key) === entry) attached.delete(key)
      for (const handle of handles) topics.unsubscribe(handle)
    },
    /** What I see of the conversation changed beyond its events (@@@view-v): open it again from what it holds. */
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

export function attachMyCopies<Handle>(viewerId: string, topics: TopicPort<Handle>,
  ingest: (writes: ImMessageWrite[]) => Promise<unknown>): () => void {
  const topic = userChannel(viewerId)
  const handles = (['call', 'sent'] as const).map(name => topics.subscribe(topic, name, (payload) => {
    let writes: ImMessageWrite[]
    try { writes = readMyCopy(name, payload, viewerId) } catch (error) {
      log.error({ event: name, error: String(error) }, 'user channel copy rejected')
      // @@@refused-event — the copy is not in the store: an open conversation it names is opened again; one not open
      // reads its newest page when it is.
      const chatId = payload && typeof payload === 'object' ? (payload as { chat_id?: unknown }).chat_id : undefined
      if (typeof chatId === 'string') refuseConversation(viewerId, chatId, error)
      return
    }
    if (writes.length) void ingest(writes).catch((error: unknown) => log.error({ event: name, error: String(error) }, 'user channel copy not stored'))
  }, { onSubscribed: () => undefined }))
  return () => { for (const handle of handles) topics.unsubscribe(handle) }
}
