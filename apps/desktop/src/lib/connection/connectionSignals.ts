// @@@connection-signals — the one place in a renderer document that listens to the raw connectivity signals and feeds
// them to the connection owner (connectionOwner.ts): the OS `online` / `offline`, the app coming to the foreground, the
// realtime socket's open / close and heartbeat answers. It also binds the owner's probe to this document's realtime client.
// Installed once per document at its entry (main.tsx, the embedded session page) before anything reads the link.
import { dataClient } from '../supabase'
import { platform } from '../../platform'
import { rendererLogger } from '../log'
import { restartRealtimeSocket, realtimeTokenExpired } from '../account/realtimeSessionManager'
import { bindProbe, noteForeground, noteHeartbeat, noteOs, noteSocket } from './connectionOwner'

const log = rendererLogger('connection/signals')
let installed = false

/** Probe the socket now: a heartbeat over an open one (finds a dead link at once), a reconnect of a closed one. */
function probe(): void {
  const realtime = dataClient.realtime
  if (realtime.getChannels().length === 0) return // nothing subscribed (signed out): nothing to bring back
  if (realtime.isConnected()) { void realtime.sendHeartbeat(); return }
  if (realtime.isConnecting() || realtimeTokenExpired()) return
  restartRealtimeSocket()
}

export function installConnectionSignals(): void {
  if (installed) return
  installed = true
  bindProbe(probe)
  noteOs(navigator.onLine !== false, { initial: true })
  window.addEventListener('online', () => noteOs(true))
  window.addEventListener('offline', () => noteOs(false))
  platform.subscribeAppForeground(noteForeground, (error) => log.error({ error }, 'app foreground subscription failed'))
  const callbacks = dataClient.realtime.stateChangeCallbacks
  callbacks.open.push(['gugu-connection-owner', () => noteSocket('open')])
  callbacks.close.push(['gugu-connection-owner', () => noteSocket('close')])
  dataClient.realtime.onHeartbeat(noteHeartbeat)
}
