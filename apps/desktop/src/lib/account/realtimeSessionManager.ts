import type { Session } from '@supabase/supabase-js'
import { dataClient } from '../supabase'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
import { rejoinStaleChannelsOnOpen } from './realtimeRejoinOnOpen'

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

/** Teardown, then connect, with the reconnect backoff starting over. The connection owner's probe; a token push replacing
 * a socket that joined with an expired token. */
export function restartRealtimeSocket(): void {
  dataClient.realtime.reconnectTimer.reset()
  dataClient.realtime.reconnectTimer.callback()
}

/**
 * @@@realtime-fresh-token — the server refuses a join with an expired token, one refusal every 5 s per socket, and every
 * later join and heartbeat on that socket waits behind them (a laptop woken after its token expired: 54 joins sent at
 * 5.5 s, the socket given up only at the second unanswered heartbeat, 55.5 s). So the socket is not reopened on an
 * expired token; the refreshed token's push opens a new one, replacing any socket that joined with the expired token.
 */
export function realtimeTokenExpired(): boolean {
  return !!pushed?.expiresAt && pushed.expiresAt * 1000 <= Date.now()
}

export async function ensureRealtimeAuth(): Promise<void> {
  installAuthListener()
  // Every channel subscribes through here (subscribeRegistryEntry), so the hook is in place before the first join.
  if (!rejoinInstalled) {
    rejoinInstalled = true
    rejoinStaleChannelsOnOpen(dataClient.realtime)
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
      const replaceSocket = token !== null && realtimeTokenExpired() && dataClient.realtime.getChannels().length > 0
      if (token) {
        await dataClient.realtime.setAuth(token)
      } else {
        await dataClient.realtime.setAuth()
      }
      pushed = { token, expiresAt: session?.expires_at ?? null }
      if (replaceSocket) restartRealtimeSocket()
      authPushedListeners.forEach((listener) => listener())
    })
  return authQueue
}
