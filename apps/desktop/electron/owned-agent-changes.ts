import type { SubscribeOwnedAgentChanges } from '@gugu/core'
import { isSubscribeFailure, subscribeStatusName } from '@gugu/core/cloud/deviceRpcProtocol'
import { subscribeAuthenticatedElectronRealtimeChannel, type ElectronManagedRealtimeChannel, type ElectronRealtimeSocket } from './realtime-channel'

type OwnerBroadcastChannel = ElectronManagedRealtimeChannel & {
  on: (kind: 'broadcast', filter: { event: string }, callback: () => void) => unknown
}

type OwnerSupabase<TChannel> = {
  realtime: ElectronRealtimeSocket
  channel: (topic: string, options: { config: { private: boolean; broadcast: { self: boolean; ack: boolean } } }) => TChannel
  removeChannel: (channel: TChannel) => unknown
}

/**
 * One broadcast event on one of the owner's private topics, heard by the main process. Broadcasts have no backlog: every
 * successful subscription (the first and each reconnect) calls `onChanged` too, so what changed while away is read again.
 */
export function subscribeDesktopOwnerBroadcast<TChannel>({ supabase, warn, topic, event, label, said, onChanged }: {
  supabase: OwnerSupabase<TChannel>
  warn: (message: string) => void
  topic: string
  event: string
  /** Names the subscription in the realtime registry. */
  label: string
  /** How its warnings name it. */
  said: string
  onChanged: () => Promise<void> | void
}): Promise<() => void> {
  let active = true
  const changed = () => {
    if (active) void Promise.resolve(onChanged()).catch(error => warn(`${said} refresh failed: ${String(error)}`))
  }
  const createChannel = () => {
    const channel = supabase.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } }) as TChannel & OwnerBroadcastChannel
    channel.on('broadcast', { event }, changed)
    return channel
  }
  return subscribeAuthenticatedElectronRealtimeChannel({
    realtime: supabase.realtime,
    removeChannel: channel => supabase.removeChannel(channel as TChannel),
  }, createChannel(), {
    label,
    createChannel,
    onStatus: (status, error) => {
      if (!active) return
      const name = subscribeStatusName(status)
      if (name === 'SUBSCRIBED' || name.endsWith('.SUBSCRIBED')) changed()
      else if (isSubscribeFailure(status)) warn(`${said} subscribe failed: ${name}${error ? ` ${error.message}` : ''}`)
    },
    reconnectOnStatus: isSubscribeFailure,
  }).then(unsubscribe => () => { active = false; unsubscribe() })
}

export function createDesktopOwnedAgentChangesSubscription<TChannel>({ supabase, warn }: {
  supabase: OwnerSupabase<TChannel>
  warn: (message: string) => void
}): SubscribeOwnedAgentChanges {
  return ({ ownerUserId, onChanged }) => subscribeDesktopOwnerBroadcast({
    supabase, warn, topic: `gugu:user:${ownerUserId}:agents`, event: 'agent_changed', label: `owned-agents:${ownerUserId}`,
    said: '[device-runtime] owned agents', onChanged,
  })
}
