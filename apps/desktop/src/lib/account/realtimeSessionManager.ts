import type { Session } from '@supabase/supabase-js'
import { dataClient } from '../supabase'
import { getRendererSession, observeRendererSession } from '../sessionPublication'

type RealtimeAuthChangeEvent = {
  event: string
  session: Session | null
}

type RealtimeAuthListener = (change: RealtimeAuthChangeEvent) => void
type RealtimeAuthPushedListener = () => void

const authListeners = new Set<RealtimeAuthListener>()
const authPushedListeners = new Set<RealtimeAuthPushedListener>()
let listenerInstalled = false
let pushedToken: string | null | undefined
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
 * No channels means nothing is subscribed (signed out): nothing to reconnect.
 */
export function reconnectRealtimeNow(): void {
  const realtime = dataClient.realtime
  if (realtime.getChannels().length === 0 || realtime.isConnected() || realtime.isConnecting()) return
  realtime.reconnectTimer.reset()
  realtime.reconnectTimer.callback()
}

export async function ensureRealtimeAuth(): Promise<void> {
  installAuthListener()
  await pushRealtimeAuth(getRendererSession()?.access_token ?? null)
}

function installAuthListener(): void {
  if (listenerInstalled) return
  listenerInstalled = true
  observeRendererSession(({ event, session }) => {
    void pushRealtimeAuth(session?.access_token ?? null).catch((error) => {
      console.error('[Realtime] auth sync error', error)
    })
    const change = { event, session }
    authListeners.forEach((listener) => listener(change))
  })
}

function pushRealtimeAuth(token: string | null): Promise<void> {
  // @@@single-realtime-auth-writer - All renderer Realtime token writes go through
  // this queue so channel callers cannot race each other with stale credentials.
  authQueue = authQueue
    .catch(() => undefined)
    .then(async () => {
      if (pushedToken === token) return
      if (token) {
        await dataClient.realtime.setAuth(token)
      } else {
        await dataClient.realtime.setAuth()
      }
      pushedToken = token
      authPushedListeners.forEach((listener) => listener())
    })
  return authQueue
}
