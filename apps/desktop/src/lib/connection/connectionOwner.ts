// @@@connection-owner — the one owner of "is this process connected" in the renderer (sync refactor SPEC §2.2).
//
// Responsibility: link (does this process have a network: OS online/offline, the realtime socket open/closed, a heartbeat
// that went unanswered), and each realtime topic's join state. It is the only module on the sync path that listens to
// those raw signals; everyone else asks it (`linkUp()`, `channelState()`) or subscribes to its events (`onLink`,
// `onChannel`). The channel registry reports each join answer here (`noteChannel`); Phoenix's own rejoin timer and join
// timeout are the one channel clock.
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
// What it does on a signal: `online` or app foreground → probe the socket now instead of at its next backoff tick
// (an open socket gets a heartbeat, so a dead one is found at once; a closed one reconnects at once, unless the token it
// would join with has expired — then the refreshed token's push opens it, @@@realtime-fresh-token).
//
// Not its job: reading data, deciding what is viewed or which cells a channel feeds, choosing which topics exist,
// refreshing the token (the session coordinator), retrying failed reads (the fetch layer's clocks). An HTTP read failing
// while the link is up is a read failure, not link-down.
import { dataClient } from '../supabase'
import { platform } from '../../platform'
import { rendererLogger } from '../log'
import { restartRealtimeSocket, realtimeTokenExpired } from '../account/realtimeSessionManager'

const log = rendererLogger('connection/owner')

export type Link = 'up' | 'down'
type LinkListener = (link: Link) => void
export type ChannelState = 'stood' | 'fell' | 'refused' | 'timed-out'
type ChannelListener = (topic: string, state: ChannelState) => void
const channels = new Map<string, ChannelState>()
const channelListeners = new Set<ChannelListener>()

let socketDown = false
let link: Link = 'up'
const listeners = new Set<LinkListener>()
let installed = false

function settle(): void {
  const next: Link = typeof navigator !== 'undefined' && navigator.onLine === false ? 'down' : socketDown ? 'down' : 'up'
  if (next === link) return
  link = next
  log.info({ link }, 'link changed')
  listeners.forEach((listener) => listener(link))
}

/** Probe the socket now: a heartbeat over an open one (finds a dead link at once), a reconnect of a closed one. */
function probe(): void {
  const realtime = dataClient.realtime
  if (realtime.getChannels().length === 0) return // nothing subscribed (signed out): nothing to bring back
  if (realtime.isConnected()) { void realtime.sendHeartbeat(); return }
  if (realtime.isConnecting() || realtimeTokenExpired()) return
  restartRealtimeSocket()
}

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  link = navigator.onLine === false ? 'down' : 'up'
  window.addEventListener('online', () => { socketDown = false; settle(); probe() })
  window.addEventListener('offline', settle)
  platform.subscribeAppForeground(probe, (error) => log.error({ error }, 'app foreground subscription failed'))
  const callbacks = dataClient.realtime.stateChangeCallbacks
  callbacks.open.push(['gugu-connection-owner', () => { socketDown = false; settle() }])
  callbacks.close.push(['gugu-connection-owner', () => {
    socketDown = true
    for (const [topic, state] of channels) if (state === 'stood') noteChannel(topic, 'fell')
    settle()
  }])
  dataClient.realtime.onHeartbeat((status) => {
    if (status === 'timeout' || status === 'disconnected') { socketDown = true; settle() }
  })
}

/** The owner's link fact. */
export function linkUp(): boolean {
  install()
  return link === 'up'
}

/** Called with the new link state on each change. */
export function onLink(listener: LinkListener): () => void {
  install()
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
  socketDown = false
  link = 'up' // the raw-signal hooks stay installed: they are once per process
}
