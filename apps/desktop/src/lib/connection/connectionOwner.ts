// @@@connection-owner — the one owner of "is this process connected" in the renderer (sync refactor SPEC §2.2).
//
// Responsibility: link (does this process have a network: OS online/offline, the realtime socket open/closed, a heartbeat
// that went unanswered). It is the only module on the sync path that listens to those raw signals; everyone else asks it
// (`linkUp()`) or subscribes to its events (`onLink`).
//
// States: link `up` | `down`.
//   down = the OS says offline, or the socket closed / a heartbeat timed out and the socket has not reopened since.
//   up   = the OS says online and the socket is open, or no socket has been asked for yet (nothing to contradict the OS).
//   While down nothing on the sync path acts; the socket's own reconnect timer is the one probe that keeps running.
//
// Events: `link up` / `link down`, each once per change.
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
  window.addEventListener('online', () => { settle(); probe() })
  window.addEventListener('offline', settle)
  platform.subscribeAppForeground(probe, (error) => log.error({ error }, 'app foreground subscription failed'))
  const callbacks = dataClient.realtime.stateChangeCallbacks
  callbacks.open.push(['gugu-connection-owner', () => { socketDown = false; settle() }])
  callbacks.close.push(['gugu-connection-owner', () => { socketDown = true; settle() }])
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

export function _resetConnectionOwnerForTesting(): void {
  listeners.clear()
  socketDown = false
  link = 'up' // the raw-signal hooks stay installed: they are once per process
}
