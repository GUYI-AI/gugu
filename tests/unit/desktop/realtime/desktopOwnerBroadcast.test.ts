import { afterEach, describe, expect, test, vi } from 'vitest'
import { subscribeDesktopOwnerBroadcast } from '../../../../apps/desktop/electron/owned-agent-changes'
import { _resetElectronRealtimeChannelRegistryForTesting, listElectronRealtimeChannelRegistry } from '../../../../apps/desktop/electron/realtime-channel'

function harness() {
  const channels: Array<{
    event?: () => void
    status?: (status: string, error?: Error) => void
    on: ReturnType<typeof vi.fn>
    subscribe: ReturnType<typeof vi.fn>
    unsubscribe: ReturnType<typeof vi.fn>
  }> = []
  const supabase = {
    realtime: { isConnected: () => true, connect: () => undefined, setAuth: vi.fn(async () => undefined) },
    channel: vi.fn(() => {
      const channel: typeof channels[number] = {
        on: vi.fn((_kind, _filter, callback) => { channel.event = () => callback({ event: 'vault_changed' }); return channel }),
        subscribe: vi.fn(callback => { channel.status = callback; return channel }),
        unsubscribe: vi.fn(async () => undefined),
      }
      channels.push(channel)
      return channel
    }),
    removeChannel: vi.fn(),
  }
  const changed = vi.fn(async () => undefined)
  const warn = vi.fn()
  return { channels, supabase, changed, warn }
}

afterEach(() => { _resetElectronRealtimeChannelRegistryForTesting(); vi.useRealTimers() })

// One owner broadcast as the main process hears it (the password vault's, the owner connections'); the main process
// hears of agents from its page, a server from its own reading of the account log (@@@owned-agents-changed).
const subscribe = ({ supabase, warn, changed }: Pick<ReturnType<typeof harness>, 'supabase' | 'warn' | 'changed'>) => subscribeDesktopOwnerBroadcast({
  supabase, warn, topic: 'gugu:user:owner-a:vault', event: 'vault_changed', said: '[vault] owner', onChanged: changed,
})

describe('main-process owner broadcast', () => {
  test('uses the private owner topic and catches up on every SUBSCRIBED', async () => {
    const { channels, supabase, changed, warn } = harness()
    const stop = await subscribe({ supabase, warn, changed })
    expect(supabase.realtime.setAuth).toHaveBeenCalledOnce()
    expect(supabase.channel).toHaveBeenCalledWith('gugu:user:owner-a:vault', {
      config: { private: true, broadcast: { self: false, ack: true } },
    })
    expect(channels[0].on).toHaveBeenCalledWith('broadcast', { event: '*' }, expect.any(Function))
    channels[0].status?.('SUBSCRIBED')
    channels[0].event?.()
    channels[0].status?.('RealtimeSubscribeStates.SUBSCRIBED')
    expect(changed).toHaveBeenCalledTimes(3)
    stop()
    channels[0].event?.()
    channels[0].status?.('SUBSCRIBED')
    expect(changed).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => expect(supabase.removeChannel).toHaveBeenCalledWith(channels[0]))
    expect(listElectronRealtimeChannelRegistry()).toEqual([])
  })

  test('warns and reconnects even when its initial subscription fails', async () => {
    vi.useFakeTimers()
    const { channels, supabase, changed, warn } = harness()
    const stop = await subscribe({ supabase, warn, changed })
    channels[0].status?.('CHANNEL_ERROR', new Error('denied'))
    expect(warn).toHaveBeenCalledWith('[vault] owner subscribe failed: CHANNEL_ERROR denied')
    await vi.advanceTimersByTimeAsync(1000)
    expect(channels).toHaveLength(2)
    channels[1].status?.('SUBSCRIBED')
    expect(changed).toHaveBeenCalledOnce()
    stop()
  })

  test('says when the subscription stops standing, and catches up when it stands again', async () => {
    vi.useFakeTimers()
    const { channels, supabase, changed, warn } = harness()
    const lost = vi.fn()
    const stop = await subscribeDesktopOwnerBroadcast({
      supabase, warn, topic: 'gugu:team:acme:activity', event: 'vault_changed', said: 'rules', onChanged: changed, onLost: lost,
    })
    channels[0].status?.('SUBSCRIBED')
    lost.mockClear()
    channels[0].status?.('CHANNEL_ERROR', new Error('gone'))
    expect(lost).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    channels[1].status?.('SUBSCRIBED')
    expect(changed).toHaveBeenCalledTimes(2)
    lost.mockClear()
    await stop()
    expect(lost).not.toHaveBeenCalled()
  })

  test('reports refresh rejection and keeps the managed subscription alive', async () => {
    const { channels, supabase, changed, warn } = harness()
    changed.mockRejectedValueOnce(new Error('cloud unavailable'))
    const stop = await subscribe({ supabase, warn, changed })
    channels[0].event?.()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith('[vault] owner refresh failed: Error: cloud unavailable')
    channels[0].event?.()
    expect(changed).toHaveBeenCalledTimes(2)
    stop()
  })
})

// realtime-js: `channel(topic)` hands back the channel already made for that topic, and `subscribe` on one that is not
// closed does nothing (RealtimeClient.channel, RealtimeChannel.subscribe in @supabase/realtime-js 2.103).
function realtimeJs() {
  type Channel = { closed: boolean; bindings: Array<{ event: string; callback: (message: { event: string; payload: unknown }) => void }>; status?: (status: string) => void
    on: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn>; unsubscribe: ReturnType<typeof vi.fn> }
  const byTopic = new Map<string, Channel>(), made: Channel[] = []
  const supabase = {
    realtime: { isConnected: () => true, connect: () => undefined, setAuth: vi.fn(async () => undefined) },
    channel: vi.fn((topic: string) => {
      const existing = byTopic.get(topic)
      if (existing) return existing
      const channel: Channel = { closed: true, bindings: [],
        on: vi.fn((_kind, filter: { event: string }, callback) => { channel.bindings.push({ event: filter.event, callback }); return channel }),
        subscribe: vi.fn(callback => { if (channel.closed) { channel.closed = false; channel.status = callback } return channel }),
        unsubscribe: vi.fn(async () => undefined) }
      byTopic.set(topic, channel); made.push(channel)
      return channel
    }),
    removeChannel: vi.fn((channel: Channel) => { for (const [topic, value] of byTopic) if (value === channel) byTopic.delete(topic) }),
  }
  const send = (channel: Channel, event: string) => {
    for (const binding of channel.bindings) if (binding.event === '*' || binding.event === event) binding.callback({ event, payload: { said: event } })
  }
  return { supabase, made, send }
}

describe('two events on one owner topic', () => {
  const topic = 'gugu:user:owner-a:events'
  const on = (supabase: ReturnType<typeof realtimeJs>['supabase'], event: string, changed: (heard?: { payload: unknown }) => void) => subscribeDesktopOwnerBroadcast({
    supabase, warn: vi.fn(), topic, event, said: event, onChanged: changed,
  })

  test('each reads once when the topic joins, whichever subscribed second', async () => {
    const { supabase, made } = realtimeJs()
    const vault = vi.fn(), connections = vi.fn()
    await on(supabase, 'vault', vault)
    await on(supabase, 'connection_changed', connections)
    made[0]!.status?.('SUBSCRIBED')
    expect(vault).toHaveBeenCalledOnce()
    expect(connections).toHaveBeenCalledOnce()
  })

  test('one that subscribes after the join reads at once; each hears only its own event', async () => {
    const { supabase, made, send } = realtimeJs()
    const vault = vi.fn(), connections = vi.fn()
    await on(supabase, 'vault', vault)
    made[0]!.status?.('SUBSCRIBED')
    await on(supabase, 'connection_changed', connections)
    expect(connections).toHaveBeenCalledOnce()
    send(made[0]!, 'connection_changed')
    expect([vault.mock.calls.length, connections.mock.calls.length]).toEqual([1, 2])
    // A join says nothing; a broadcast is handed on.
    expect(connections.mock.calls).toEqual([[undefined], [{ payload: { said: 'connection_changed' } }]])
    send(made[0]!, 'vault')
    expect([vault.mock.calls.length, connections.mock.calls.length]).toEqual([2, 2])
  })

  test('the read of one that subscribes after the join comes after its subscribe call returns, as a join does', async () => {
    const { supabase, made } = realtimeJs()
    await on(supabase, 'vault', vi.fn())
    made[0]!.status?.('SUBSCRIBED')
    // The owner connections keep what the call returns before they accept a read (connection-runtime `watching`).
    let kept = false
    const seen: boolean[] = []
    const pending = on(supabase, 'connection_changed', () => { seen.push(kept) })
    kept = true
    await pending
    expect(seen).toEqual([true])
  })

  test('the topic is left only when its last event stops', async () => {
    const { supabase, made, send } = realtimeJs()
    const vault = vi.fn(), connections = vi.fn()
    const stopVault = await on(supabase, 'vault', vault)
    const stopConnections = await on(supabase, 'connection_changed', connections)
    made[0]!.status?.('SUBSCRIBED')
    stopVault()
    await Promise.resolve()
    expect(supabase.removeChannel).not.toHaveBeenCalled()
    send(made[0]!, 'connection_changed')
    expect(connections).toHaveBeenCalledTimes(2)
    stopConnections()
    await vi.waitFor(() => expect(supabase.removeChannel).toHaveBeenCalledWith(made[0]))
  })
})
