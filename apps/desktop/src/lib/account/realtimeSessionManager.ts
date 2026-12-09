import type { Session } from '@supabase/supabase-js'
import { dataClient } from '../supabase'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
import { forgetClosedConnection, rejoinStaleChannelsOnOpen } from './realtimeRejoinOnOpen'

type RealtimeAuthChangeEvent = {
  event: string
  session: Session | null
}

type RealtimeAuthListener = (change: RealtimeAuthChangeEvent) => void
type RealtimeAuthPushedListener = () => void

const authListeners = new Set<RealtimeAuthListener>()
const authPushedListeners = new Set<RealtimeAuthPushedListener>()
let listenerInstalled = false
let rejoinInstalled = false
let pushed: { token: string | null; expiresAt: number | null } | undefined
let authQueue: Promise<void> = Promise.resolve()

export function observeRealtimeAuth(listener: RealtimeAuthListener): () => void {
  installAuthListener()
  authListeners.add(listener)
  return () => authListeners.delete(listener)
}

export function onRealtimeAuthPushed(listener: RealtimeAuthPushedListener): () => void {
  authPushedListeners.add(listener)
  return () => authPushedListeners.delete(listener)
}

/**
 * @@@realtime-resume — back to the foreground, visible again, or online: a socket that is down reconnects now instead of at
 * its next backoff tick (up to 10 s after a long outage), with its backoff starting over. The step is the socket's own
 * reconnect (teardown, then connect; it stays down while the page is hidden), and the open socket rejoins its errored
 * channels, whose resubscribe re-reads the list lines (the list's messages come on those channels, not on the journal).
 * No channels means nothing is subscribed (signed out): nothing to reconnect. An expired token waits for its refresh
 * (@@@realtime-fresh-token).
 */
export function reconnectRealtimeNow(): void {
  const realtime = dataClient.realtime
  if (realtime.getChannels().length === 0 || realtime.isConnected() || realtime.isConnecting() || pushedTokenExpired()) return
  restartSocket()
}

function restartSocket(): void {
  dataClient.realtime.reconnectTimer.reset()
  dataClient.realtime.reconnectTimer.callback()
}

/**
 * @@@realtime-fresh-token — the server refuses a join with an expired token, one refusal every 5 s per socket, and every
 * later join and heartbeat on that socket waits behind them (a laptop woken after its token expired: 54 joins sent at
 * 5.5 s, the socket given up only at the second unanswered heartbeat, 55.5 s). So the socket is not reopened on an
 * expired token; the refreshed token's push opens a new one, replacing any socket that joined with the expired token.
 */
function pushedTokenExpired(): boolean {
  return !!pushed?.expiresAt && pushed.expiresAt * 1000 <= Date.now()
}

export async function ensureRealtimeAuth(): Promise<void> {
  installAuthListener()
  // Every channel subscribes through here (subscribeRegistryEntry), so the hook is in place before the first join.
  if (!rejoinInstalled) {
    rejoinInstalled = true
    rejoinStaleChannelsOnOpen(dataClient.realtime)
    forgetClosedConnection(dataClient.realtime)
  }
  await pushRealtimeAuth(getRendererSession())
}

function installAuthListener(): void {
  if (listenerInstalled) return
  listenerInstalled = true
  observeRendererSession(({ event, session }) => {
    void pushRealtimeAuth(session).catch((error) => {
      console.error('[Realtime] auth sync error', error)
    })
    const change = { event, session }
    authListeners.forEach((listener) => listener(change))
  })
}

function pushRealtimeAuth(session: Session | null): Promise<void> {
  const token = session?.access_token ?? null
  // @@@single-realtime-auth-writer - All renderer Realtime token writes go through
  // this queue so channel callers cannot race each other with stale credentials.
  authQueue = authQueue
    .catch(() => undefined)
    .then(async () => {
      if (pushed?.token === token) return
      const replaceSocket = token !== null && pushedTokenExpired() && dataClient.realtime.getChannels().length > 0
      if (token) {
        await dataClient.realtime.setAuth(token)
      } else {
        await dataClient.realtime.setAuth()
      }
      pushed = { token, expiresAt: session?.expires_at ?? null }
      if (replaceSocket) restartSocket()
      authPushedListeners.forEach((listener) => listener())
    })
  return authQueue
}
