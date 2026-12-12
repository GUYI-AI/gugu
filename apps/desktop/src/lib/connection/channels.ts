import type { RealtimeChannel, RealtimeClient } from '@supabase/supabase-js'
import { rendererLogger } from '../log'
import type { Clock } from './clock'
import type { Link } from './link'
import { tellEach } from './tellEach'

/**
 * @@@channels - the socket and every channel on it: who listens to what, joining, falling, and telling when a channel
 * stands (SPEC 2.2). Nobody else subscribes a realtime channel in this document.
 *
 * A topic is wanted while it has listeners; that is all a listener says, connected or not. A socket is wanted while a
 * topic is. The library's channel objects live on one connection: a connection that ends takes them all with it, and the
 * next one gets new ones, so nothing of an old connection is ever rejoined, resent or left.
 *
 * Joins go out at most JOINS at a time: more only queue on the server (it answers some 60 a second) with the heartbeat's
 * reply behind them. A join that is refused is answered all the same. When none is waited for any more, `onSettled` tells
 * which topics that answered: once after the whole wave of a new connection, and for one that fell alone, just that one.
 * A connection that is over before they were answered ends the wait too: each topic that asked hears `unanswered`.
 */
const JOINS = 32
/** How long an overdue heartbeat may take once the person is back in the app. */
const ANSWER_MS = 5_000
/** How long a connection may take to open, or a probe to be answered. A network that swallows the handshake says nothing,
 * and a browser waits minutes. */
const OPEN_MS = 10_000
const CONFIG = { config: { private: true, broadcast: { self: false, ack: true } } }
const SOCKET = 'socket'
/**
 * @@@waited-for - while somebody waits for the link (the person may be looking, or what they wrote has not gone) the socket
 * is tried again in 2 s at the latest, each a little different so that not everybody comes back at once. After 2 minutes of
 * that it is a long outage, and the clock's own steps hold; a person's return or write starts the 2 minutes again.
 */
const WAITED_MS = 2_000
const WAITED_FOR_MS = 120_000
/**
 * @@@probe - while the link is not up and no socket stands, the socket's turn on its clock asks a small request without
 * sign-in instead (`probe`), on the same clock and pace: one for one, nothing more. An answer of any status proves the
 * link, and the socket goes at once. Chromium holds back a page's WebSocket after failed ones, by the minutes of a long
 * break (services/network/websocket_throttler.cc), and HTTP not: the socket tried all through a break is late after it.
 * A probe that never answered in this document is not believed: a backend without that address, or without its CORS
 * headers, fails it like a dead network. Until one answer the turns go to the probe and the socket by turns.
 */

/** `refused`: the server said no. `unanswered`: it said nothing in time, or no connection came about to ask it on. Either
 * is tried again, on the topic's own clock or the socket's. */
export type ChannelState = 'stood' | 'fell' | 'refused' | 'unanswered'
type OnState = (state: ChannelState, why?: Error) => void
/** The event's own payload, and its name. */
type OnEvent = (payload: unknown, event: string) => void
type Listener = { event: string; onEvent: OnEvent; onState: OnState | undefined }
type Topic = { name: string; listeners: Set<Listener>; channel: RealtimeChannel | null; standing: boolean }

const log = rendererLogger('connection/channels')

export type Channels = ReturnType<typeof createChannels>

export function createChannels(at: {
  realtime: RealtimeClient
  link: Link
  /** The socket's reconnects: they run while the link is unknown or down (they, or the probe in their turn, are how that is
   * found out), whatever the OS says: an offline it never takes back would hold them for good. */
  socketClock: Clock
  joinClock: Clock
  token: () => string | null
  expired: () => boolean
  /** `@@@probe`: a request that any reachable backend answers, never from a cache. */
  probe: (signal: AbortSignal) => Promise<Response>
}) {
  const { realtime, link, socketClock, joinClock } = at
  const topics = new Map<string, Topic>()
  const queue = new Set<Topic>(), joining = new Set<Topic>()
  /** Topics whose answer the current wave waits for, and those it has. */
  const awaited = new Set<Topic>()
  let answered: string[] = []
  const settledListeners = new Set<(topics: readonly string[]) => void>(), answeredListeners = new Set<() => void>()

  /** `waiting`: for the last connection to be gone; the library opens none before that and does not say so. */
  let socket: 'none' | 'waiting' | 'probing' | 'opening' | 'open' = 'none'
  let stood = false
  let closing: Promise<unknown> = Promise.resolve()
  /** Since when the socket has been tried in vain, or since a person last did something meanwhile. */
  let tryingSince: number | null = null
  let token: string | null = null
  /** The last heartbeat answered, and what was known of the link when the last one was sent. */
  let lastBeat = 0
  /** The open socket's heartbeat is being answered: what says the link is back now says it of this socket. */
  let beatProves = false
  let asked = 0
  let deadline: ReturnType<typeof setTimeout> | undefined
  /** The probe that is out; whether one ever answered here, and whether the last turn was one (@@@probe). */
  let probing: AbortController | null = null
  let probeAnswers = false
  let probedLast = false

  // ── The socket ───────────────────────────────────────────────────────────

  function connect(): void {
    if (socket !== 'none' || topics.size === 0 || !at.token()) return
    socket = 'waiting'
    void closing.then(() => {
      if (socket !== 'waiting') return
      probedLast = link.state() !== 'up' && (probeAnswers || !probedLast)
      if (probedLast) { probe(); return }
      socket = 'opening'
      stood = false // of this connection, not the last
      realtime.connect()
      deadline = setTimeout(ended, OPEN_MS)
      if (!realtime.isConnecting() && !realtime.isConnected()) ended() // the library opened none
    })
  }

  /** The socket's turn while the link is not up: an answer is the link back, and then the socket; none is a try in vain. */
  function probe(): void {
    socket = 'probing'
    const mine = probing = new AbortController()
    const said = link.request()
    const late = setTimeout(() => mine.abort(), OPEN_MS)
    void at.probe(mine.signal).then((response) => {
      void response.body?.cancel()
      probeAnswers = true
      return response.ok ? 'served' as const : 'answered' as const
    }, () => 'failed' as const).then((outcome) => {
      clearTimeout(late)
      if (probing !== mine) return // let go meanwhile: back by something else, or nobody listens any more
      probing = null
      if (outcome === 'failed') { said('failed'); ended(); return }
      socket = 'none'
      said(outcome) // back: its own connect goes first
      connect()
    })
  }

  function opened(): void {
    if (topics.size === 0) { void realtime.disconnect(); return }
    socket = 'open'
    clearTimeout(deadline)
    deadline = undefined
    lastBeat = Date.now()
    for (const topic of topics.values()) { queue.add(topic); awaited.add(topic) }
    link.socketOpened()
    joinNext()
  }

  /** The connection is over: its close says so, or a heartbeat nobody answered, which dates the break to its sending. */
  function ended(since = link.proofs()): void {
    if (socket === 'none' || socket === 'waiting') return
    const all = [...topics.values()], fell = all.filter(topic => topic.standing)
    const asking = socket === 'open' ? all.filter(topic => awaited.has(topic)) : all
    log.info({ was: socket, stood, fell: fell.length }, 'socket ended')
    letGo()
    link.socketEnded(stood, since)
    stood = false
    tryingSince ??= Date.now()
    again()
    for (const topic of fell) tell(topic, 'fell')
    for (const topic of asking) tell(topic, 'unanswered')
    if (asking.length) tellEach(answeredListeners, listener => listener())
  }

  function again(): void {
    const soon = link.waitedFor() && Date.now() - tryingSince! < WAITED_FOR_MS
    socketClock.failed(SOCKET, connect, soon ? WAITED_MS * (0.75 + Math.random() / 4) : undefined)
  }

  /** The person did something while the socket is tried in vain: that starts over. */
  function anew(): void {
    if (tryingSince === null) return
    tryingSince = Date.now()
    if (!socketClock.waiting(SOCKET)) return
    socketClock.done(SOCKET)
    again()
  }
  link.onActed(anew)

  /** Closes the connection and takes every channel off it. What the library still holds to send goes with it. */
  function letGo(): void {
    socket = 'none'
    clearTimeout(deadline)
    deadline = undefined
    const out = probing
    probing = null
    out?.abort()
    leaving.clear() // they go with the connection
    const gone = realtime.disconnect()
    closing = closing.then(() => gone)
    for (const topic of topics.values()) { drop(topic); joinClock.done(topic.name) }
    realtime.sendBuffer.length = 0
    queue.clear()
    joining.clear()
    awaited.clear()
    answered = []
  }

  /**
   * @@@heartbeat - asks the open connection whether it still is one; no answer in ANSWER_MS ends it. One question at a
   * time: the library takes a second heartbeat while one is out for a dead connection, and a phone that froze the page
   * left the library's own timer overdue, which would send that second one.
   */
  function ask(): void {
    if (deadline !== undefined) return
    deadline = setTimeout(() => ended(asked), ANSWER_MS)
    if (realtime.pendingHeartbeatRef) return
    clearTimeout(realtime.heartbeatTimer)
    void realtime.sendHeartbeat()
  }

  /** The link is back: a connection now, from the start of its clock. One that was open may have died in the break, and
   * one still opening may be trying the dead network. */
  link.onBack(() => {
    // Back by this socket's own answer: it is alive, no question to ask it.
    if (socket === 'open') { if (stood && !beatProves) ask(); unsaid(); joinNext(); return }
    if (socket === 'opening' || socket === 'probing') letGo()
    socketClock.done(SOCKET)
    tryingSince = null
    connect()
  })
  link.onRead(settle)

  /** The person is back, the link as it was: no question unless the library's is overdue, which is when a phone froze it. */
  function appReturned(): void {
    if (socket === 'open') { if (Date.now() - lastBeat > realtime.heartbeatIntervalMs) ask() }
    else { anew(); connect() }
  }

  realtime.stateChangeCallbacks.open.push(['gugu-channels', opened])
  realtime.stateChangeCallbacks.close.push(['gugu-channels', () => ended()])
  realtime.onHeartbeat((status) => {
    if (status === 'sent') asked = link.proofs()
    else if (status === 'timeout') ended(asked)
    else if (status === 'ok' || status === 'error') {
      lastBeat = Date.now()
      clearTimeout(deadline)
      deadline = undefined
      // Answered on the connection that is open now: the link is up, though the OS said offline and never took it back.
      if (socket === 'open') { beatProves = true; link.socketAnswered(); beatProves = false }
    }
  })

  /** A new sign-in: standing channels are given it, and what waited for one joins now. */
  function credentialChanged(): void {
    const next = at.token()
    if (next === token) return
    token = next
    if (!next) return
    void realtime.setAuth(next)
    if (!socketClock.waiting(SOCKET)) connect()
    joinNext()
  }

  // ── Channels ─────────────────────────────────────────────────────────────

  /** An expired sign-in is refused, and holds up every join behind it: none goes out until it is renewed and given to the
   * socket (`credentialChanged`). None goes out while the link is down either: they wait for it to be back. */
  function joinNext(): void {
    if (socket !== 'open' || at.expired() || token !== at.token() || link.state() !== 'up') return
    for (const topic of queue) {
      if (joining.size >= JOINS) return
      queue.delete(topic)
      joining.add(topic)
      join(topic)
    }
  }

  function join(topic: Topic): void {
    const channel = realtime.channel(topic.name, CONFIG)
    topic.channel = channel
    channel.on('broadcast', { event: '*' }, message => deliver(topic, message as { event: string; payload?: unknown }))
    channel.subscribe((status, error) => {
      // A connection going down errs its channels before it says so itself; that is `ended`'s to tell.
      if (topic.channel !== channel || !realtime.isConnected()) return
      if (status === 'SUBSCRIBED') standing(topic)
      else fallen(topic, status === 'TIMED_OUT' ? 'unanswered' : joining.has(topic) ? 'refused' : 'fell', error)
    })
  }

  function standing(topic: Topic): void {
    topic.standing = true
    joinClock.done(topic.name)
    over(topic, 'stood')
  }

  function fallen(topic: Topic, state: ChannelState, why?: Error): void {
    log.warn({ topic: topic.name, state, error: why?.message }, 'channel does not stand')
    drop(topic)
    joinClock.failed(topic.name, () => { awaited.add(topic); queue.add(topic); joinNext() })
    over(topic, state, why)
  }

  /** Takes its channel away. Leaving is said and done at once, so a new one of the same name may follow; while the link is
   * down it is said when the link is back, on the same connection, or never if that connection ends. */
  function drop(topic: Topic): void {
    const { channel } = topic
    topic.channel = null
    topic.standing = false
    if (channel && socket === 'open' && link.state() !== 'up') { leaving.add(channel); return }
    void channel?.unsubscribe()
  }
  const leaving = new Set<RealtimeChannel>()
  function unsaid(): void { for (const channel of leaving) void channel.unsubscribe(); leaving.clear() }

  /** Its answer is in, or it fell: told, then the next join goes, then the wave may be over. */
  function over(topic: Topic, state: ChannelState, why?: Error): void {
    joining.delete(topic)
    const counts = awaited.delete(topic)
    if (counts) answered.push(topic.name)
    tell(topic, state, why)
    joinNext()
    if (counts) settle()
  }

  function settle(): void {
    if (awaited.size > 0 || answered.length === 0) return
    if (!stood) { stood = true; tryingSince = null; socketClock.done(SOCKET); log.info({ topics: answered.length }, 'channels answered') }
    if (link.writing()) return // what reads on this goes after what was written
    const names = answered
    answered = []
    tellEach(settledListeners, listener => listener(names))
    tellEach(answeredListeners, listener => listener())
  }

  function tell(topic: Topic, state: ChannelState, why?: Error): void {
    tellEach(topic.listeners, (listener) => { if (topic.listeners.has(listener)) listener.onState?.(state, why) })
  }

  function deliver(topic: Topic, message: { event: string; payload?: unknown }): void {
    tellEach(topic.listeners, (listener) => {
      if (listener.event === '*' || listener.event === message.event) listener.onEvent(message.payload, message.event)
    })
  }

  /**
   * Listen to one event of a topic (`*`: all of them); returns the stop. `onState` is told every change of its channel,
   * and at once when it stands already. The channel goes with the topic's last listener.
   */
  function listen(name: string, event: string, onEvent: OnEvent, onState?: OnState): () => void {
    const listener: Listener = { event, onEvent, onState }
    const topic: Topic = topics.get(name) ?? { name, listeners: new Set(), channel: null, standing: false }
    topic.listeners.add(listener)
    if (!topics.has(name)) {
      topics.set(name, topic)
      if (socket === 'open') { queue.add(topic); awaited.add(topic); joinNext() }
      else if (!socketClock.waiting(SOCKET)) connect()
    } else if (topic.standing) queueMicrotask(() => { if (topic.standing && topic.listeners.has(listener)) onState?.('stood') })
    return () => {
      if (!topic.listeners.delete(listener) || topic.listeners.size > 0) return
      topics.delete(name)
      joinClock.done(name)
      queue.delete(topic)
      joining.delete(topic)
      awaited.delete(topic)
      drop(topic)
      if (topics.size === 0) { letGo(); socketClock.done(SOCKET); link.socketEnded(false, link.proofs()); return }
      joinNext()
      settle()
    }
  }

  return {
    listen,
    /** Say an event on a topic this document listens to; resolves with the server's word on it. Fails unless it stands. */
    async send(name: string, event: string, payload: unknown): Promise<'ok' | 'timed out' | 'error'> {
      const topic = topics.get(name)
      if (!topic?.channel || !topic.standing) throw new Error(`Channel ${name} does not stand`)
      return topic.channel.send({ type: 'broadcast', event, payload })
    },
    stands: (name: string): boolean => topics.get(name)?.standing === true,
    /** Connected, no join is waited for, and what was written has gone. */
    settled: (): boolean => socket === 'open' && awaited.size === 0 && !link.writing(),
    /** A join is waited for, or the connection it goes out on. Not so while the socket waits for its clock. */
    answering: (): boolean => socket === 'waiting' || socket === 'probing' || socket === 'opening' || awaited.size > 0 || link.writing(),
    /** No join is waited for any more; the topics that were answered since the last time. */
    onSettled(listener: (topics: readonly string[]) => void): () => void {
      settledListeners.add(listener)
      return () => { settledListeners.delete(listener) }
    },
    /** `answering` is over: settled, or the connection ended instead. */
    onAnswered(listener: () => void): () => void {
      answeredListeners.add(listener)
      return () => { answeredListeners.delete(listener) }
    },
    appReturned,
    credentialChanged,
  }
}
