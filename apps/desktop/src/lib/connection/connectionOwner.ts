// @@@connection-owner — the one owner of "is this process connected" in the renderer (sync refactor SPEC §2.2).
//
// Responsibility: link (does this process have a network: OS online/offline, the realtime socket open or ended), and each realtime topic's join state. It knows no client, window or platform: the connection
// side (`connectionSignals.ts`, the one place that listens to those raw signals) feeds them in (`noteOs`, `noteSocket`,
// `noteForeground`) and binds the probe (`bindProbe`); everyone else asks the owner (`linkUp()`,
// `channelState()`) or subscribes to its events (`onLink`, `onChannel`). The channel registry reports each join answer
// here (`noteChannel`); Phoenix's own rejoin timer and join timeout are the one channel clock. So the owner and the read
// clocks built on it load anywhere, with no renderer client behind them.
//
// States: link `up` | `down` | `unknown` (SPEC §2.2). The socket standing and the link are two facts, not one: the realtime
// service can be down while reads still answer.
//   down    = the OS says offline; or the socket is not standing and the last request since it fell failed in the network
//             (no connection, timeout — not an HTTP answer).
//   up      = the socket stands (or none was asked for yet); or it is not standing and a request since it fell got an HTTP
//             answer (any status): realtime is down, reads are not.
//   unknown = the socket is not standing and no request has said either since it fell (or since `online`).
//   Up: everything reads. Unknown: no scheduled read and no retry clock, but a read a person asks for (opening a screen,
//   returning to the app, opening a conversation) goes once, and its outcome decides. Down: nothing on the sync path acts;
//   the socket clock's reconnects and the OS `online` are what end it. No timer of the owner's own probes anything:
//   the evidence is the reads that go anyway (`noteRequest`, fed by the fetch layer and by the answers the desktop's main
//   process gets, @@@host-answers) and the socket clock's reconnects.
//
//   channel (per topic): `stood` (joined on the current socket) | `fell` (errored or closed, or the socket under it went
//   away) | `refused` (the server answered the join with an error: membership revoked, group archived) | `timed-out` (no
//   answer within the join timeout). Refused counts as answered; fell and timed-out wait for Phoenix's rejoin.
//
// Events: `link up` / `link down`, each once per change; `socket open` (`onSocketOpen`); `channel (topic, state)` on each join answer or fall;
// `wave answered` (`onWave`, with the topics it joined): a wave is the joins going out together — every topic this
// process holds when the socket opens; a channel subscribed, or fallen and rejoined, while it stands is a wave of one, or
// joins the wave not yet answered. It is answered when each of its joins has stood, been refused or timed out (@@@wave);
// `back` (`onBack`): the app came back — the
// person returned to it, the system resumed it, the OS came online — while the link is not down.
// @@@back — `back` is the one place that says "came back"; it is not focus. A window taking focus is frequent and says
// nothing about what was missed, so it only checks the socket (a heartbeat); `back` is when reads that do not need the
// socket (HTTP: the account drain, the whole list) go at once, beside the reconnect instead of behind the joins. A push
// arriving is not `back`: it does not read again what failed (the fetch layer's one clock does that). Offline, nothing
// is said.
//
// What it does on a signal: `online` → the bound probe reconnects a closed socket now (its clock starts over); app
// foreground → the probe sends a heartbeat over an open socket, so one that died while the app slept is found at once.
// A closed socket is reconnected on the socket clock (connectionSignals.ts), not by the library's own timer.
//
// Not its job: reading data, deciding what is viewed or which cells a channel feeds, choosing which topics exist,
// refreshing the token (the session coordinator), retrying failed reads (the fetch layer's clocks). A request failing
// while the socket stands is a read failure, not link-down.
import { rendererLogger } from '../log'

const log = rendererLogger('connection/owner')

export type Link = 'up' | 'down' | 'unknown'
type LinkListener = (link: Link) => void
export type ChannelState = 'stood' | 'fell' | 'refused' | 'timed-out'
type ChannelListener = (topic: string, state: ChannelState) => void
const channels = new Map<string, ChannelState>()
const channelListeners = new Set<ChannelListener>()

let osOnline = true
let socketStanding = true // no socket asked for yet: nothing says down
// What requests said since the socket fell (or since `online`): nothing yet, an HTTP answer, a network failure.
let evidence: 'none' | 'answered' | 'failed' = 'none'
let link: Link = 'up'
const listeners = new Set<LinkListener>()
let probe: (why: 'back' | 'focus') => void = () => {}
// Topics the registry holds (joining or joined); the current wave's topics, and those of them not yet answered.
const held = new Set<string>()
let wave: { topics: Set<string>; waiting: Set<string> } | null = null
const openListeners = new Set<() => void>()
const waveListeners = new Set<(topics: readonly string[]) => void>()

// @@@join-gate — at most JOINS_IN_FLIGHT joins await an answer; the next goes when one is answered. Sending a whole wave
// at once queued it on the server (55–75 answers/s measured): a join answered after 10 s was timed out and sent again by
// the library, lengthening the queue, and heartbeat replies waited behind it until the socket dropped (1,000 groups:
// 211 resends; 2,000: the socket closed). A slot is held from the send to the answer (stood, refused, timed out, fell):
// a refused join retried by Phoenix holds one only while that retry is on the way.
/**
 * Joins awaiting an answer. Keeping the server busy needs rate × round trip in flight: 75/s × 0.18 s ≈ 13 (the shortest
 * join answer measured is ~180 ms). 32 leaves room for a slower link while the server stays the limit (32 / 0.18 s ≈
 * 178/s), and bounds what a heartbeat reply waits behind to ~32 / 55 s ≈ 0.6 s. One in flight would cost a round trip per
 * join (300 groups × 0.18 s = 54 s).
 */
export const JOINS_IN_FLIGHT = 32
const inFlight = new Set<string>()
const queued = new Map<string, () => void>()

/** `send` the join of `topic` now if a slot is free, else when one is (one waiting send per topic: the latest). */
export function admitJoin(topic: string, send: () => void): void {
  queued.delete(topic)
  if (!inFlight.has(topic) && inFlight.size >= JOINS_IN_FLIGHT) { queued.set(topic, send); return }
  inFlight.add(topic)
  send()
}

function freeSlot(topic: string): void {
  queued.delete(topic)
  if (!inFlight.delete(topic)) return
  for (const [next, send] of queued) {
    if (inFlight.size >= JOINS_IN_FLIGHT) return
    queued.delete(next)
    inFlight.add(next)
    send()
  }
}

/** `topics` go out in the current wave (a new one if none is waiting). */
function joinWave(topics: Iterable<string>): void {
  wave ??= { topics: new Set(), waiting: new Set() }
  for (const topic of topics) { wave.topics.add(topic); wave.waiting.add(topic) }
}

function answered(topic: string): void {
  if (wave?.waiting.delete(topic) && wave.waiting.size === 0) answerWave()
}
const backListeners = new Set<() => void>()

function back(): void {
  if (link === 'down') return
  log.info({ link }, 'back')
  backListeners.forEach((listener) => listener())
}

/** Says the new link; `true` when it came up from not up, which is `back` (said here, once). */
function settle(): boolean {
  const next: Link = !osOnline ? 'down' : socketStanding || evidence === 'answered' ? 'up' : evidence === 'failed' ? 'down' : 'unknown'
  if (next === link) return false
  const was = link
  link = next
  log.info({ link }, 'link changed')
  listeners.forEach((listener) => listener(link))
  // @@@up-is-back — the link coming up after it was not is the app coming back, whatever said so (an HTTP answer after a
  // break, the socket standing again, the OS online): read now, reconnect now, retry delays start over (SPEC §2.2). A
  // socket attempt that fails while requests answer leaves the link up (noteSocket), so it is said once, not per attempt.
  if (was === 'up' || next !== 'up') return false
  probe('back')
  back()
  return true
}

/** The connection side binds the socket probe: `back` (the OS online, the system resumed, the person returned to the
 * app: reconnect a closed socket now, its clock starting over) or `focus` (a window took focus, often: only check an
 * open socket with a heartbeat). */
export function bindProbe(next: (why: 'back' | 'focus') => void): void {
  probe = next
}

/** The OS's last word on the network (a closed socket is reconnected only while it says online). */
export function osSaysOnline(): boolean {
  return osOnline
}

/** The OS network state: its first reading at install, then each `online` / `offline`. `online` also probes the socket. */
export function noteOs(online: boolean, { initial = false } = {}): void {
  osOnline = online
  if (online && !initial) evidence = 'none' // what failed before the OS came back says nothing now
  if (!settle() && online && !initial) { probe('back'); back() }
}

/** The app came to the foreground: `resume` (the system woke, or a phone app resumed) is a return; `focus` only checks
 * the socket (an open one may have died while the app slept). */
export function noteForeground(why: 'focus' | 'resume'): void {
  probe(why === 'resume' ? 'back' : 'focus')
  if (why === 'resume') back()
}

/** The person returned to the app (the window shown again after they left: lib/foregroundReturn.ts). */
export function noteReturn(): void {
  probe('back')
  back()
}

/** The realtime socket opened or ended (@@@socket-end: closed, or a heartbeat unanswered); its end fells every channel
 * that stood on it. */
export function noteSocket(state: 'open' | 'close'): void {
  if (state === 'open') {
    socketStanding = true
    evidence = 'none'
    settle()
    wave = null
    joinWave(held) // Phoenix joins every channel of the socket again on open
    if (wave!.waiting.size === 0) answerWave()
    openListeners.forEach((listener) => listener())
    return
  }
  // A reconnect attempt that fails closes again: the evidence gathered since the socket fell still holds.
  if (!socketStanding) return
  socketStanding = false
  evidence = 'none'
  // Every join on it is gone with it; the next open's rejoins pass the gate again.
  queued.clear()
  inFlight.clear()
  for (const [topic, channel] of channels) if (channel === 'stood') noteChannel(topic, 'fell')
  settle()
}

/** A request's outcome (the fetch layer, for every request): an HTTP answer of any status, or a failure in the network.
 * It is evidence about the link only while the socket is not standing; an aborted request is not a reading. */
export function noteRequest(outcome: 'answered' | 'failed'): void {
  if (socketStanding || evidence === outcome) return
  evidence = outcome
  settle()
}

/** The owner's link fact: up (scheduled reads, retries and clocks run). */
export function linkUp(): boolean {
  return link === 'up'
}

/** The owner's link state, `unknown` included (a read a person asks for goes unless it is `down`). */
export function currentLink(): Link {
  return link
}

/** Called with the new link state on each change. */
export function onLink(listener: LinkListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Called each time the socket opens. The link may have come up before it (an HTTP answer), so it does not say this. */
export function onSocketOpen(listener: () => void): () => void {
  openListeners.add(listener)
  return () => { openListeners.delete(listener) }
}

/** The channel registry reports a join answer or a fall of `topic`. */
export function noteChannel(topic: string, state: ChannelState): void {
  channels.set(topic, state)
  freeSlot(topic)
  channelListeners.forEach((listener) => listener(topic, state))
  if (state === 'fell') {
    // Fallen on a socket that still stands (the server dropped this one channel): Phoenix rejoins it there, a wave of one.
    // A socket closing fells its channels before it opens again, where they go out in the open's wave.
    if (socketStanding && held.has(topic)) joinWave([topic])
    return
  }
  answered(topic)
}

/** The registry is joining `topic` (a new channel, or one replaced); it stays held until `forgetChannel`. While the socket
 * stands the join goes out now: a wave of one, or part of the wave not yet answered. */
export function noteJoining(topic: string): void {
  held.add(topic)
  if (socketStanding) joinWave([topic])
}

/** No join of `topic` will come on this socket: the registry let it go, or it needs a new channel (closed by the server,
 * or its token never reached the socket) that it makes later, which notes it joining again. No answer is awaited from it. */
export function forgetChannel(topic: string): void {
  held.delete(topic)
  freeSlot(topic)
  answered(topic)
}

function answerWave(): void {
  const topics = [...wave!.topics]
  wave = null
  log.info({ topics: topics.length, listeners: waveListeners.size }, 'wave answered')
  waveListeners.forEach((listener) => listener(topics))
}

/** Called with its topics each time a wave of joins is answered (@@@wave). */
export function onWave(listener: (topics: readonly string[]) => void): () => void {
  waveListeners.add(listener)
  return () => { waveListeners.delete(listener) }
}

/** Called each time the app comes back (@@@back), never while the link is down. */
export function onBack(listener: () => void): () => void {
  backListeners.add(listener)
  return () => { backListeners.delete(listener) }
}

/** The last known state of `topic`'s channel; undefined before its first answer. */
export function channelState(topic: string): ChannelState | undefined {
  return channels.get(topic)
}

/** Called on each join answer or fall. */
export function onChannel(listener: ChannelListener): () => void {
  channelListeners.add(listener)
  return () => { channelListeners.delete(listener) }
}

export function _resetConnectionOwnerForTesting(): void {
  listeners.clear()
  channels.clear()
  channelListeners.clear()
  held.clear()
  inFlight.clear()
  queued.clear()
  wave = null
  waveListeners.clear()
  backListeners.clear()
  osOnline = true
  socketStanding = true
  evidence = 'none'
  link = 'up' // the bound probe stays: the connection side binds it once per document
}
