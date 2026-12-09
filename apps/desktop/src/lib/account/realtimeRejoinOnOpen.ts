import type { RealtimeClient } from '@supabase/supabase-js'

/**
 * @@@rejoin-on-open — a new connection starts with no channel joined on it, so a channel that still reads "joined" when a
 * connection opens was joined on one that is gone, and is marked errored here so the opening connection rejoins it.
 * Phoenix errors the channels only from the old connection's close event, and its teardown (the reconnect on resume,
 * phoenix's own visibility reconnect, restartSocket) stops waiting for that close after ~1.5 s and drops the handler. On a
 * dead link (a phone resumed from the background) the close came later: the channels stayed "joined", the new socket sent
 * no phx_join, and nothing arrived until a reload. Runs before the channels' own open handlers, which rejoin errored ones.
 */
export function rejoinStaleChannelsOnOpen(realtime: RealtimeClient): void {
  realtime.stateChangeCallbacks.open.unshift(['gugu-rejoin-on-open', () => {
    for (const channel of realtime.getChannels()) {
      if (channel.state === 'joined') channel.state = 'errored'
    }
  }])
}

/**
 * @@@reconnect-at-once — a connection that was open and closes (a phone resumed from the background: the link died while
 * it slept) is opened again at once, spread over 0–250 ms so a server restart does not bring every client back in the
 * same instant; a connect that fails after that backs off 1 / 2 / 5 / 10 s. Phoenix counts tries from the last open.
 */
export const realtimeReconnectAfterMs = (tries: number): number =>
  tries <= 1 ? Math.random() * 250 : [1_000, 2_000, 5_000][tries - 2] ?? 10_000

const WEBSOCKET_CLOSED = 3

/**
 * @@@closed-conn-teardown — a closed connection can send nothing more, yet phoenix's teardown before the next connect
 * waits for its send buffer to drain (150·n ms, up to ~1.5 s). A phone resumed from the background closes with a
 * heartbeat still buffered, so its reconnect waited the full 1.5 s. The connection is forgotten once it has closed: the
 * next teardown has nothing to wait for.
 */
export function forgetClosedConnection(realtime: RealtimeClient): void {
  const socket = (realtime as unknown as { socketAdapter: { getSocket(): { conn: { readyState: number } | null } } }).socketAdapter.getSocket()
  realtime.stateChangeCallbacks.close.push(['gugu-forget-closed', () => {
    if (socket.conn?.readyState === WEBSOCKET_CLOSED) socket.conn = null
  }])
}
