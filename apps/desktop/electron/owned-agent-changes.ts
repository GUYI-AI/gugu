import { isSubscribeFailure, subscribeStatusName } from '@gugu/core/cloud/deviceRpcProtocol'
import { subscribeAuthenticatedElectronRealtimeChannel, type ElectronManagedRealtimeChannel, type ElectronRealtimeSocket } from './realtime-channel'

type OwnerBroadcastChannel = ElectronManagedRealtimeChannel & {
  on: (kind: 'broadcast', filter: { event: string }, callback: (message: { event?: unknown; payload?: unknown }) => void) => unknown
}

type OwnerSupabase<TChannel> = {
  realtime: ElectronRealtimeSocket
  channel: (topic: string, options: { config: { private: boolean; broadcast: { self: boolean; ack: boolean } } }) => TChannel
  removeChannel: (channel: TChannel) => unknown
}

type Listener = { event: string; changed: (heard?: { payload: unknown }) => void; failed: (message: string) => void; lost: () => void }
type TopicSubscription = { listeners: Set<Listener>; joined: boolean; subscribed: Promise<() => Promise<void>> }

// @@@owner-topic-shared - realtime-js hands every `channel(topic)` the same channel object, and `subscribe` on a channel
// that is not closed does nothing: a second subscription to a topic never heard SUBSCRIBED, so it lost the read its join
// owes (the owner connections lost theirs whenever the password vault subscribed first). One subscription per client
// and topic, shared by every event on it.
type ClientSubscriptions = { live: Map<string, TopicSubscription>; leaving: Map<string, Promise<void>> }
const subscriptions = new WeakMap<object, ClientSubscriptions>()

/**
 * One broadcast event on a private topic of the signed-in account, heard by the main process. Broadcasts have no backlog: every
 * successful subscription (the first and each reconnect) calls `onChanged` too, so what changed while away is read again;
 * so does joining a topic another event already holds. `heard`: the broadcast itself; none for a subscription.
 * `onLost`: the subscription stopped standing; `onChanged` comes again once it does.
 */
export async function subscribeDesktopOwnerBroadcast<TChannel>({ supabase, warn, topic, event, said, onChanged, onLost }: {
  supabase: OwnerSupabase<TChannel>
  warn: (message: string) => void
  topic: string
  event: string
  /** How its warnings name it. */
  said: string
  onChanged: (heard?: { payload: unknown }) => Promise<void> | void
  onLost?: () => void
}): Promise<() => Promise<void>> {
  let active = true
  const changed = (heard?: { payload: unknown }) => {
    if (active) void Promise.resolve(onChanged(heard)).catch(error => warn(`${said} refresh failed: ${String(error)}`))
  }
  const listener: Listener = { event, changed, failed: message => { if (active) warn(`${said} subscribe failed: ${message}`) },
    lost: () => { if (active) onLost?.() } }
  const client: ClientSubscriptions = subscriptions.get(supabase) ?? { live: new Map(), leaving: new Map() }
  subscriptions.set(supabase, client)
  let subscription = client.live.get(topic)
  if (subscription) subscription.listeners.add(listener)
  else {
    const created: TopicSubscription = { listeners: new Set([listener]), joined: false, subscribed: undefined! }
    const createChannel = () => {
      const channel = supabase.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } }) as TChannel & OwnerBroadcastChannel
      channel.on('broadcast', { event: '*' }, message => {
        for (const each of created.listeners) if (each.event === message?.event) each.changed({ payload: message.payload })
      })
      return channel
    }
    // A topic being left is handed back by realtime-js until it is gone.
    const left = client.leaving.get(topic) ?? Promise.resolve()
    created.subscribed = left.then(() => subscribeAuthenticatedElectronRealtimeChannel({
      realtime: supabase.realtime,
      removeChannel: channel => supabase.removeChannel(channel as TChannel),
    }, createChannel(), {
      label: topic,
      createChannel,
      onUnavailable: () => {
        created.joined = false
        for (const each of created.listeners) each.lost()
      },
      onJoined: () => {
        created.joined = true
        for (const each of created.listeners) each.changed()
      },
      onStatus: (status, error) => {
        if (!isSubscribeFailure(status)) return
        created.joined = false
        for (const each of created.listeners) each.failed(`${subscribeStatusName(status)}${error ? ` ${error.message}` : ''}`)
      },
      reconnectOnStatus: isSubscribeFailure,
    }))
    client.live.set(topic, created)
    created.subscribed.catch(() => { if (client.live.get(topic) === created) client.live.delete(topic) })
    subscription = created
  }
  const held = subscription
  try { await held.subscribed } catch (error) { held.listeners.delete(listener); throw error }
  // Joined before this event subscribed: its read, after the call returns as a join's would (callers keep what it returns first).
  if (held.joined) changed()
  // The stop settles once the channel has left (or at once while other events still hold it): subscribing the same
  // topic before that gets the leaving one back.
  return () => {
    active = false
    if (!held.listeners.delete(listener) || held.listeners.size) return Promise.resolve()
    if (client.live.get(topic) === held) client.live.delete(topic)
    const leaving = held.subscribed.then(stop => stop()).catch(() => undefined)
    client.leaving.set(topic, leaving)
    void leaving.then(() => { if (client.leaving.get(topic) === leaving) client.leaving.delete(topic) })
    return leaving
  }
}
