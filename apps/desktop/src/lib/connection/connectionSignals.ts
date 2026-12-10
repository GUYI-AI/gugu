// @@@connection-signals — the one place in a renderer document that listens to the raw connectivity signals and feeds
// them to the connection owner (connectionOwner.ts): the OS `online` / `offline`, the app coming to the foreground, the
// realtime socket's open / close and heartbeat answers. It also binds the owner's probe to this document's realtime client,
// and owns the socket's reconnect clock.
// Installed once per document at its entry (main.tsx, the embedded session page) before anything reads the link.
import { dataClient } from '../supabase'
import { platform } from '../../platform'
import { rendererLogger } from '../log'
import { gateRealtimeConnect, restartRealtimeSocket, realtimeTokenExpired, wantFreshRealtimeToken } from '../account/realtimeSessionManager'
import { closedChannelWaits } from '../account/realtimeChannel'
import { bindProbe, noteForeground, noteOs, noteRequest, noteSocket, osSaysOnline } from './connectionOwner'
import { createReadClock } from './readClock'

const log = rendererLogger('connection/signals')
let installed = false

/**
 * Open the socket again. @@@attempt-or-next — a tick that opens nothing leaves the next one due, so the clock never stops
 * while a socket is wanted:
 * - nothing subscribed (signed out): no socket is wanted; the next subscribe connects it (realtime-js `subscribe` on a
 *   closed socket), through the socket gate;
 * - already open or opening: that attempt's open or close answers the clock;
 * - the token it would join with has expired (@@@realtime-fresh-token): the session's owner is asked for a fresh one,
 *   whose push opens the socket; the clock asks again on its next step until then. A refresh that keeps failing shows
 *   the session banner (SessionExpiredNotice); one refused for good signs out to the login page.
 */
function reconnect(): void {
  const realtime = dataClient.realtime
  if (!socketWanted() || realtime.isConnected() || realtime.isConnecting()) return
  if (realtimeTokenExpired()) { wantFreshRealtimeToken(); socketClock.failed('socket'); return }
  restartRealtimeSocket()
}

/** A channel the server closed has left the library and waits for an open socket to be subscribed again: it wants one too. */
const socketWanted = (): boolean => dataClient.realtime.getChannels().length > 0 || closedChannelWaits()

// @@@socket-clock — a closed socket is reconnected on its retry clock (SPEC §2.3: 1 / 2 / 5 / 10 s, then 10 s), not by the
// library's own timer (its reconnectAfterMs is off, supabase.ts). The socket is one of the ways the link is found
// (§2.2), so the clock runs while the link is unknown; it waits only while the OS says offline. Coming back — the OS
// online, the system resuming, the person returning to the app — starts it over with a reconnect at once (a window
// taking focus does not: it is too frequent). An open socket answers it.
// Capped at 10 s, not the reads' 30 s: after a long break the socket is how the link is found when no request answers.
const SOCKET_DELAYS_MS = [1_000, 2_000, 5_000, 10_000]
const socketClock = createReadClock<'socket'>(reconnect, osSaysOnline, SOCKET_DELAYS_MS)

/** `back`: reconnect a closed socket now, its clock starting over (not while the OS says offline). `focus`: only the
 * heartbeat. Either way a heartbeat over an open socket finds one that died while the app slept. */
function probe(why: 'back' | 'focus'): void {
  const realtime = dataClient.realtime
  if (!socketWanted()) return // nothing subscribed (signed out): nothing to bring back
  if (realtime.isConnected()) { void realtime.sendHeartbeat(); return }
  if (why === 'back' && osSaysOnline()) { socketClock.forget('socket'); reconnect() }
}

/**
 * @@@socket-end — the one end of a socket, whoever says it first: its close, or a heartbeat that went unanswered. The
 * library waits ~1.5 s for the close of a socket it gives up and then drops the handler, so on a dead link the close never
 * comes; and its own reconnect is off (@@@socket-clock). Saying it twice changes nothing.
 * @@@one-join-per-channel — what was buffered for a socket that closed is dropped with it. A channel subscribed while
 * the socket was down buffers its join; the socket closing errs the channel, and on the next open Phoenix rejoins it —
 * the buffered join would go out too, a second join of the same topic that the server answers by closing the first
 * (reconnect joins must equal channels). Every channel is joined afresh on open, so nothing buffered is lost.
 */
function socketEnded(): void {
  dataClient.realtime.sendBuffer.length = 0
  noteSocket('close')
  socketClock.failed('socket')
}

export function installConnectionSignals(): void {
  if (installed) return
  installed = true
  // @@@socket-gate: a connect the owner did not ask for goes only when nothing holds the socket.
  gateRealtimeConnect(() => osSaysOnline() && !realtimeTokenExpired() && !socketClock.waiting('socket'),
    () => log.info({ online: osSaysOnline(), expired: realtimeTokenExpired() }, 'socket connect held'))
  bindProbe(probe)
  noteOs(navigator.onLine !== false, { initial: true })
  window.addEventListener('online', () => noteOs(true))
  window.addEventListener('offline', () => noteOs(false))
  platform.subscribeAppForeground(noteForeground, (error) => log.error({ error }, 'app foreground subscription failed'))
  // @@@host-answers: an answer another process of this app got is a request answered (the owner counts it as its own).
  platform.subscribeHostCloudAnswers(() => noteRequest('answered'))
  const callbacks = dataClient.realtime.stateChangeCallbacks
  callbacks.open.push(['gugu-connection-owner', () => { socketClock.answered('socket'); noteSocket('open') }])
  callbacks.close.push(['gugu-connection-owner', socketEnded])
  dataClient.realtime.onHeartbeat((status) => { if (status === 'timeout' || status === 'disconnected') socketEnded() })
}
