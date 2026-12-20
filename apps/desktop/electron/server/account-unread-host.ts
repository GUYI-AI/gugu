import type { RuntimeAuth } from '@gugu/core'
import { isSubscribeFailure } from '@gugu/core/cloud/deviceRpcProtocol'
import type { LocalConversationHides } from '@gugu/core/shared/ui/chatModels'
import { createLogger } from '../lib/logger'
import { subscribeAuthenticatedElectronRealtimeChannel, type ElectronManagedRealtimeChannel } from '../realtime-channel'
import { makeChatClient, supabase } from '../supabase'
import { createAccountUnread } from './account-unread'

type BroadcastChannel = ElectronManagedRealtimeChannel & {
  on: (kind: 'broadcast', filter: { event: string }, callback: (message: { payload?: unknown }) => void) => unknown
}

/**
 * The desktop account process's unread badge (account-unread.ts), on its real sources: `user:<id>` and the head channel
 * of each listed group (the private channels the page's list hears, lib/chatChannelNames.ts), chat.my_list as this
 * account, its hides in this process's view state.
 * Returns its stop.
 */
export async function startAccountUnread(input: {
  accountId: string
  getAuth: () => Promise<RuntimeAuth | null>
  hidesOf: (accountId: string) => LocalConversationHides
  onStaged: (listener: (key: string) => void) => () => void
  report: (count: number) => void
}): Promise<() => void> {
  const log = createLogger('account-unread')
  const unread = createAccountUnread({
    viewerId: input.accountId,
    myList: async (ids) => {
      const auth = await input.getAuth()
      if (!auth) throw new Error('This account is not signed in')
      const { data, error } = await makeChatClient(auth.accessToken).rpc('my_list', ids ? { p_chat_ids: [...ids] } : {})
      if (error) throw error
      return data
    },
    hides: () => input.hidesOf(input.accountId),
    report: input.report,
    failed: (error) => log.warn({ error: String(error) }, 'unread badge read failed; read again'),
    groups: (groups) => {
      for (const [group, stop] of heads) if (!groups.has(group)) { heads.delete(group); void stop.then(leave => leave()) }
      for (const group of groups) if (!heads.has(group)) heads.set(group, follow(`chat:${group}:head`, {
        hear: payload => unread.headEvent(group, payload), joined: () => unread.headJoined(group),
      }))
    },
  })
  const heads = new Map<string, Promise<() => Promise<void>>>()
  const follow = (topic: string, on: { hear: (payload: unknown) => void; joined: () => void }) => {
    const createChannel = () => {
      const channel = supabase.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } }) as unknown as BroadcastChannel
      channel.on('broadcast', { event: '*' }, (message) => on.hear(message.payload))
      return channel
    }
    return subscribeAuthenticatedElectronRealtimeChannel({
      realtime: supabase.realtime,
      removeChannel: channel => supabase.removeChannel(channel as never),
    }, createChannel(), {
      label: `account-unread:${topic}`,
      createChannel,
      // Every successful subscription, the first and each after a drop: what it is about read, then what is said meanwhile.
      onJoined: on.joined,
      reconnectOnStatus: isSubscribeFailure,
    })
  }
  const hidden = `/hidden`, mine = `view:${input.accountId}/`
  const stopHides = input.onStaged((key) => { if (key.startsWith(mine) && key.endsWith(hidden)) unread.hidesChanged() })
  const unsubscribe = await follow(`user:${input.accountId}`, { hear: payload => unread.event(payload), joined: () => unread.joined() })
  return () => {
    unread.stop(); stopHides(); void unsubscribe()
    for (const stop of heads.values()) void stop.then(leave => leave())
    heads.clear()
  }
}
