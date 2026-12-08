// @@@connection-owner — the one owner of "is this process connected" in the renderer (sync refactor SPEC §2.2).
//
// Responsibility: link (does this process have a network: OS online/offline, the realtime socket open/closed, a heartbeat
// that went unanswered), and each realtime topic's join state. It knows no client, window or platform: the connection
// side (`connectionSignals.ts`, the one place that listens to those raw signals) feeds them in (`noteOs`, `noteSocket`,
// `noteHeartbeat`, `noteForeground`) and binds the probe (`bindProbe`); everyone else asks the owner (`linkUp()`,
// `channelState()`) or subscribes to its events (`onLink`, `onChannel`). The channel registry reports each join answer
// here (`noteChannel`); Phoenix's own rejoin timer and join timeout are the one channel clock. So the owner and the read
// clocks built on it load anywhere, with no renderer client behind them.
//
// States: link `up` | `down`.
//   down = the OS says offline, or the socket closed / a heartbeat timed out, and neither `online` nor the socket opening
//          has said otherwise since.
//   up   = `online` fired or the socket opened since the last sign of down (the probe then checks the socket; a dead one
//          times its heartbeat out and the link goes down again), or no socket has been asked for yet.
//   While down nothing on the sync path acts; the socket's own reconnect timer is the one probe that keeps running.
//
//   channel (per topic): `stood` (joined on the current socket) | `fell` (errored or closed, or the socket under it went
//   away) | `refused` (the server answered the join with an error: membership revoked, group archived) | `timed-out` (no
//   answer within the join timeout). Refused counts as answered; fell and timed-out wait for Phoenix's rejoin.
//
// Events: `link up` / `link down`, each once per change; `channel (topic, state)` on each join answer or fall.
//
// What it does on a signal: `online` or app foreground → run the bound probe now instead of waiting for the socket's next
// backoff tick (connectionSignals: an open socket gets a heartbeat, so a dead one is found at once; a closed one reconnects
// at once, unless the token it would join with has expired — then the refreshed token's push opens it, @@@realtime-fresh-token).
//
// Not its job: reading data, deciding what is viewed or which cells a channel feeds, choosing which topics exist,
// refreshing the token (the session coordinator), retrying failed reads (the fetch layer's clocks). An HTTP read failing
// while the link is up is a read failure, not link-down.
import { rendererLogger } from '../log'

const log = rendererLogger('connection/owner')

export type Link = 'up' | 'down'
type LinkListener = (link: Link) => void
export type ChannelState = 'stood' | 'fell' | 'refused' | 'timed-out'
type ChannelListener = (topic: string, state: ChannelState) => void
const channels = new Map<string, ChannelState>()
const channelListeners = new Set<ChannelListener>()

let osOnline = true
let socketDown = false
let link: Link = 'up'
const listeners = new Set<LinkListener>()
let probe: () => void = () => {}

function settle(): void {
  const next: Link = !osOnline || socketDown ? 'down' : 'up'
  if (next === link) return
  link = next
  log.info({ link }, 'link changed')
  listeners.forEach((listener) => listener(link))
}

/** The connection side binds the socket probe (heartbeat over an open socket, reconnect of a closed one). */
export function bindProbe(next: () => void): void {
  probe = next
}

/** The OS network state: its first reading at install, then each `online` / `offline`. `online` also probes the socket. */
export function noteOs(online: boolean, { initial = false } = {}): void {
  osOnline = online
  if (online && !initial) socketDown = false
  settle()
  if (online && !initial) probe()
}

/** The app came to the foreground: probe the socket now. */
export function noteForeground(): void {
  probe()
}

/** The realtime socket opened or closed; a close fells every channel that stood on it. */
export function noteSocket(state: 'open' | 'close'): void {
  if (state === 'open') { socketDown = false; settle(); return }
  socketDown = true
  for (const [topic, channel] of channels) if (channel === 'stood') noteChannel(topic, 'fell')
  settle()
}

/** A heartbeat answer; an unanswered one (or a disconnected socket) means the link is down. */
export function noteHeartbeat(status: string): void {
  if (status === 'timeout' || status === 'disconnected') { socketDown = true; settle() }
}

/** The owner's link fact. */
export function linkUp(): boolean {
  return link === 'up'
}

/** Called with the new link state on each change. */
export function onLink(listener: LinkListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The channel registry reports a join answer or a fall of `topic`. */
export function noteChannel(topic: string, state: ChannelState): void {
  channels.set(topic, state)
  channelListeners.forEach((listener) => listener(topic, state))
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
  osOnline = true
  socketDown = false
  link = 'up' // the bound probe stays: the connection side binds it once per document
}
