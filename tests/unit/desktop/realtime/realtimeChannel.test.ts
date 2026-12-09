// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
type SubscribeCallback = (status: string, error?: Error) => void
type BroadcastCallback = (payload: unknown) => void
type FakeChannel = {
  on: ReturnType<typeof vi.fn>
  subscribe: ReturnType<typeof vi.fn>
  unsubscribe: ReturnType<typeof vi.fn>
  _subscribe: (status: string, error?: Error) => void
  _broadcast: (event: string, payload: unknown) => void
}
const { authPushedListeners, linkListeners } = vi.hoisted(() => ({
  authPushedListeners: new Set<() => void>(),
  linkListeners: new Set<(link: 'up' | 'down') => void>(),
}))
// The connection owner says when the link is back (its own probing is tested in connectionOwner.test.ts).
vi.mock('../../../../apps/desktop/src/lib/connection/connectionOwner', () => ({
  linkUp: () => true,
  onLink: (listener: (link: 'up' | 'down') => void) => { linkListeners.add(listener); return () => linkListeners.delete(listener) },
  noteChannel: vi.fn(),
  noteJoining: vi.fn(),
  forgetChannel: vi.fn(),
  admitJoin: vi.fn((_topic: string, send: () => void) => send()),
}))
const linkBack = () => linkListeners.forEach((listener) => listener('up'))
let fakeChannel: FakeChannel
function makeFakeChannel(): FakeChannel {
  let callback: SubscribeCallback | null = null
  let joinedOnce = false
  const broadcastListeners = new Map<string, BroadcastCallback[]>()
  const channel = {
    on: vi.fn((_type: string, filter: { event: string }, handler: BroadcastCallback) => {
      const listeners = broadcastListeners.get(filter.event) ?? []
      listeners.push(handler)
      broadcastListeners.set(filter.event, listeners)
      return channel
    }),
    subscribe: vi.fn((cb: SubscribeCallback) => {
      if (joinedOnce) throw new Error("tried to join multiple times. 'join' can only be called a single time per channel instance")
      joinedOnce = true
      callback = cb
      return channel
    }),
    unsubscribe: vi.fn(async () => 'ok'),
    // The Phoenix channel the registry routes joins through (@@@join-gate).
    channelAdapter: { channel: { rejoin: vi.fn() } },
    _subscribe: (status: string, error?: Error) => {
      callback?.(status, error)
    },
    _broadcast: (event: string, payload: unknown) => {
      for (const listener of broadcastListeners.get(event) ?? []) listener(payload)
      for (const listener of broadcastListeners.get('*') ?? []) listener({ event, payload })
    },
  }
  return channel
}
vi.mock('../../../../apps/desktop/src/lib/supabase', () => {
  const dataClient = {
    channel: vi.fn(() => fakeChannel),
    removeChannel: vi.fn(async () => 'ok'),
    realtime: { isConnected: vi.fn(() => true) },
  }
  return { dataClient }
})
vi.mock('../../../../apps/desktop/src/lib/realtimeSessionManager', () => ({
  ensureRealtimeAuth: vi.fn(async () => undefined),
  onRealtimeAuthPushed: vi.fn((listener: () => void) => {
    authPushedListeners.add(listener)
    return () => authPushedListeners.delete(listener)
  }),
}))
import { dataClient } from '../../../../apps/desktop/src/lib/supabase'
import { noteChannel } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { ensureRealtimeAuth } from '../../../../apps/desktop/src/lib/realtimeSessionManager'
import {
  _resetRealtimeChannelRegistryForTesting,
  debugEmitRealtimeChannelStatus,
  listRealtimeChannelRegistry,
  subscribePrivateUserEventBus,
  subscribeAuthenticatedRealtimeChannel,
  unsubscribePrivateUserEventBus,
  unsubscribeAuthenticatedRealtimeChannel,
} from '../../../../apps/desktop/src/lib/realtimeChannel'
async function flushAuthQueue(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}
beforeEach(() => {
  vi.useRealTimers()
  fakeChannel = makeFakeChannel()
  vi.mocked(dataClient.channel).mockReset()
  vi.mocked(dataClient.channel).mockImplementation(() => fakeChannel as never)
  vi.mocked(dataClient.removeChannel).mockReset()
  vi.mocked(dataClient.removeChannel).mockResolvedValue('ok')
  vi.mocked(dataClient.realtime.isConnected).mockReset()
  vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
  vi.mocked(ensureRealtimeAuth).mockClear()
  vi.mocked(ensureRealtimeAuth).mockResolvedValue(undefined)
  _resetRealtimeChannelRegistryForTesting()
})
afterEach(() => {
  vi.useRealTimers()
})
describe('realtime channel registry', () => {
  it('tracks a subscribed channel through the shared auth boundary', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list:user-1')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list:user-1', status: 'authenticating', lastError: null },
    ])
    await flushAuthQueue()
    expect(ensureRealtimeAuth).toHaveBeenCalledTimes(1)
    expect(fakeChannel.subscribe).toHaveBeenCalledTimes(1)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list:user-1', status: 'subscribing', lastError: null },
    ])
    fakeChannel._subscribe('SUBSCRIBED')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list:user-1', status: 'subscribed', lastError: null },
    ])
  })
  it('reports raw subscribe status to the owner before registry mapping', async () => {
    const onStatus = vi.fn()
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'device-rpc:dev-1', { onStatus })
    await flushAuthQueue()
    const error = new Error('socket closed')
    fakeChannel._subscribe('TIMED_OUT', error)
    expect(onStatus).toHaveBeenCalledWith('TIMED_OUT', error)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'device-rpc:dev-1', status: 'error', lastError: 'TIMED_OUT' },
    ])
  })
  it('marks failures and releases owned channels through the same owner', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'agent:runtime')
    await flushAuthQueue()
    fakeChannel._subscribe('CHANNEL_ERROR', new Error('socket closed'))
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'agent:runtime', status: 'error', lastError: 'CHANNEL_ERROR' },
    ])
    unsubscribeAuthenticatedRealtimeChannel(fakeChannel as never)
    expect(dataClient.removeChannel).toHaveBeenCalledWith(fakeChannel)
    await flushAuthQueue()
    expect(listRealtimeChannelRegistry()).toEqual([])
  })
  it('reports unexpected remote closed callbacks as realtime failures', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list')
    await flushAuthQueue()
    fakeChannel._subscribe('CLOSED')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'error', lastError: 'CLOSED' },
    ])
  })
  it('keeps channel cleanup failures visible in the realtime registry', async () => {
    const removeError = new Error('remove boom')
    vi.mocked(dataClient.removeChannel).mockRejectedValue(removeError)
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list')
    await flushAuthQueue()
    fakeChannel._subscribe('SUBSCRIBED')
    unsubscribeAuthenticatedRealtimeChannel(fakeChannel as never)
    await flushAuthQueue()
    expect(dataClient.removeChannel).toHaveBeenCalledWith(fakeChannel)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'error', lastError: 'remove boom' },
    ])
  })
  it('drops channels from the registry only after cleanup succeeds', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list')
    await flushAuthQueue()
    fakeChannel._subscribe('SUBSCRIBED')
    unsubscribeAuthenticatedRealtimeChannel(fakeChannel as never)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'closed', lastError: null },
    ])
    await flushAuthQueue()
    expect(listRealtimeChannelRegistry()).toEqual([])
  })
  it('does not resurrect a channel when the owner releases it mid-reconnect', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    // Hold the reconnect's unsubscribe() open so the owner can release during the in-flight window.
    let resolveRetryUnsub: () => void = () => undefined
    firstChannel.unsubscribe = vi.fn(() => new Promise<'ok'>((resolve) => {
      resolveRetryUnsub = () => resolve('ok')
    })) as never
    // Keep removeChannel pending so the registry entry survives — the 'closed' status, not entry
    // deletion, must be what stops the reconnect from rebuilding the channel.
    vi.mocked(dataClient.removeChannel).mockReturnValue(new Promise(() => undefined) as never)
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    const ownerHandle = subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    firstChannel._subscribe('SUBSCRIBED')
    firstChannel._subscribe('CLOSED')
    linkBack()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'reconnecting', lastError: 'CLOSED' },
    ])
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    unsubscribeAuthenticatedRealtimeChannel(ownerHandle)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'closed' },
    ])
    resolveRetryUnsub()
    await flushAuthQueue()
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(secondChannel.subscribe).not.toHaveBeenCalled()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'closed' },
    ])
  })
  // @@@one-channel-clock: Phoenix rejoins an errored channel itself; a channel the server closed is replaced when the
  // link is back, never on a timer of ours.
  it('leaves an errored channel to Phoenix, and replaces one the server closed when the link is back', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    firstChannel._subscribe('CHANNEL_ERROR')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'error', lastError: 'CHANNEL_ERROR' },
    ])
    vi.advanceTimersByTime(60_000)
    await flushAuthQueue()
    expect(firstChannel.unsubscribe).not.toHaveBeenCalled()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    firstChannel._subscribe('CLOSED')
    vi.advanceTimersByTime(60_000)
    expect(firstChannel.unsubscribe).not.toHaveBeenCalled()
    linkBack()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'reconnecting', lastError: 'CLOSED' },
    ])
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'subscribing', lastError: null },
    ])
    secondChannel._subscribe('SUBSCRIBED')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'subscribed', lastError: null },
    ])
  })
  it('while the socket is down, a failed channel is not replaced: Phoenix rejoins it when the socket reopens', async () => {
    vi.useFakeTimers()
    const channel = makeFakeChannel()
    vi.mocked(dataClient.channel).mockReturnValue(channel as never)
    const onSubscribed = vi.fn()
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list', { onSubscribed })
    await flushAuthQueue()
    channel._subscribe('SUBSCRIBED')
    expect(onSubscribed).toHaveBeenCalledTimes(1)
    // offline for ten minutes: every backoff round passes, and the network-back event fires before the socket is open
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(false)
    channel._subscribe('CHANNEL_ERROR')
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(30_000)
      await flushAuthQueue()
    }
    linkBack()
    await flushAuthQueue()
    // nothing was queued for the socket to flush on its return: no leave, no second channel, no second join
    expect(channel.unsubscribe).not.toHaveBeenCalled()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(channel.subscribe).toHaveBeenCalledTimes(1)
    // the socket reopens and Phoenix's rejoin answers on the same channel
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    channel._subscribe('SUBSCRIBED')
    expect(listRealtimeChannelRegistry()).toMatchObject([{ label: 'chat:list', status: 'subscribed' }])
    expect(onSubscribed).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
  })

  // T19 (1640 leave/join pairs on one reconnect): reconnect joins = channels. Across a socket drop and return the app
  // makes no second channel, sends no leave and no join of its own: each channel's one rejoin is Phoenix's (counted on the
  // wire by the cells: joins after the reconnect = topics).
  it('reconnect joins = channels: 50 channels across a socket drop and return, no new channel, no leave, no extra join', async () => {
    vi.useFakeTimers()
    const topics = Array.from({ length: 50 }, (_, i) => `chat:${i}:head`)
    const made = new Map(topics.map((topic) => [topic, makeFakeChannel()]))
    vi.mocked(dataClient.channel).mockClear()
    vi.mocked(dataClient.removeChannel).mockClear()
    vi.mocked(dataClient.channel).mockImplementation(((topic: string) => made.get(topic)) as never)
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    for (const topic of topics) subscribeAuthenticatedRealtimeChannel(() => dataClient.channel(topic), topic)
    await flushAuthQueue()
    for (const channel of made.values()) channel._subscribe('SUBSCRIBED')
    expect(dataClient.channel).toHaveBeenCalledTimes(50)

    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(false)
    for (const channel of made.values()) channel._subscribe('CHANNEL_ERROR')
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(30_000); await flushAuthQueue() }
    linkBack()
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    for (const channel of made.values()) channel._subscribe('SUBSCRIBED')
    vi.advanceTimersByTime(60_000)
    await flushAuthQueue()

    expect(dataClient.channel).toHaveBeenCalledTimes(50)
    expect(dataClient.removeChannel).not.toHaveBeenCalled()
    for (const channel of made.values()) {
      expect(channel.subscribe).toHaveBeenCalledTimes(1)
      expect(channel.unsubscribe).not.toHaveBeenCalled()
    }
    expect(listRealtimeChannelRegistry().filter((entry) => entry.status === 'subscribed')).toHaveLength(50)
    vi.mocked(dataClient.channel).mockImplementation((() => fakeChannel) as never)
  })

  it('tells the connection owner each join answer: stood, refused over an open socket, fell with the socket, timed out', async () => {
    vi.useFakeTimers()
    vi.mocked(noteChannel).mockClear()
    const first = makeFakeChannel()
    vi.mocked(dataClient.channel).mockReturnValueOnce(first as never)
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(false)
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:g:head'), 'chat:g:head')
    await flushAuthQueue()
    // a join waiting on a down socket is not timed out by us: Phoenix's join timeout is the one
    vi.advanceTimersByTime(60_000)
    expect(listRealtimeChannelRegistry()[0]).toMatchObject({ status: 'subscribing' })
    first._subscribe('CHANNEL_ERROR')
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    first._subscribe('SUBSCRIBED')
    first._subscribe('CHANNEL_ERROR', new Error('Unauthorized: You do not have permissions to read from this Channel topic'))
    first._subscribe('TIMED_OUT')
    expect(vi.mocked(noteChannel).mock.calls).toEqual([
      ['chat:g:head', 'fell'], ['chat:g:head', 'stood'], ['chat:g:head', 'refused'], ['chat:g:head', 'timed-out'],
    ])
    linkBack()
    expect(first.unsubscribe, 'Phoenix rejoins a refused or timed-out channel; the link coming back does not replace it').not.toHaveBeenCalled()
  })

  it('cleans up the recovered physical channel when the owner releases a stale handle', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    const ownerHandle = subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    firstChannel._subscribe('SUBSCRIBED')
    firstChannel._subscribe('CLOSED')
    linkBack()
    await flushAuthQueue()
    await flushAuthQueue()
    secondChannel._subscribe('SUBSCRIBED')
    unsubscribeAuthenticatedRealtimeChannel(ownerHandle)
    expect(dataClient.removeChannel).toHaveBeenCalledWith(secondChannel)
    await flushAuthQueue()
    expect(listRealtimeChannelRegistry()).toEqual([])
  })
  it('keeps realtime auth failures explicit and retries them after auth changes', async () => {
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    vi.mocked(ensureRealtimeAuth)
      .mockRejectedValueOnce(new Error('missing realtime token'))
      .mockResolvedValue(undefined)
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    expect(firstChannel.subscribe).not.toHaveBeenCalled()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'auth_error', lastError: 'missing realtime token' },
    ])
    for (const listener of authPushedListeners) listener()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'reconnecting', lastError: 'missing realtime token' },
    ])
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
  })
  it('keeps injected auth-error debug status explicit for visible diagnostics', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    firstChannel._subscribe('SUBSCRIBED')
    const injected = debugEmitRealtimeChannelStatus('chat:list', 'auth_error', 'JWT expired')
    expect(injected).toMatchObject({
      id: 'rt-1',
      label: 'chat:list',
      status: 'auth_error',
      lastError: 'JWT expired',
      receivedBroadcastCount: 0,
      lastBroadcastEvent: null,
      lastBroadcastPayloadJson: null,
      broadcastEventCounts: {},
      lastBroadcastPayloadJsonByEvent: {},
    })
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'auth_error', lastError: 'JWT expired' },
    ])
    vi.advanceTimersByTime(60_000)
    expect(firstChannel.unsubscribe, 'no timer of ours replaces it').not.toHaveBeenCalled()
    authPushedListeners.forEach((listener) => listener())
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'reconnecting', lastError: 'JWT expired' },
    ])
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
    secondChannel._subscribe('SUBSCRIBED')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'chat:list', status: 'subscribed', lastError: null },
    ])
  })
  it('does not subscribe when the owner has already released intent', async () => {
    const live = false
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'stale', { shouldSubscribe: () => live })
    await flushAuthQueue()
    expect(fakeChannel.subscribe).not.toHaveBeenCalled()
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'stale', status: 'authenticating' },
    ])
  })
  it('shares one private user event bus channel across removable listeners', async () => {
    const messageListener = vi.fn()
    const collabListener = vi.fn()
    const messageHandle = subscribePrivateUserEventBus('user-1', 'message_created', messageListener)
    const collabHandle = subscribePrivateUserEventBus('user-1', 'group_collab_changed', collabListener)
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(fakeChannel.subscribe).toHaveBeenCalledTimes(1)
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'gugu:user:user-1:events', status: 'subscribing', lastError: null },
    ])
    fakeChannel._broadcast('message_created', { payload: { id: 'message-1' } })
    expect(messageListener).toHaveBeenCalledTimes(1)
    expect(messageListener).toHaveBeenCalledWith({ payload: { id: 'message-1' } })
    expect(collabListener).not.toHaveBeenCalled()
    unsubscribePrivateUserEventBus(messageHandle)
    expect(dataClient.removeChannel).not.toHaveBeenCalled()
    fakeChannel._broadcast('message_created', { payload: { id: 'message-2' } })
    fakeChannel._broadcast('group_collab_changed', { payload: { chat_id: 'chat-1' } })
    expect(messageListener).toHaveBeenCalledTimes(1)
    expect(collabListener).toHaveBeenCalledTimes(1)
    unsubscribePrivateUserEventBus(collabHandle)
    expect(dataClient.removeChannel).toHaveBeenCalledTimes(1)
    expect(dataClient.removeChannel).toHaveBeenCalledWith(fakeChannel)
    await flushAuthQueue()
    expect(listRealtimeChannelRegistry()).toEqual([])
  })
  it('recreates the private user event bus physical channel when recovering', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    const listener = vi.fn()
    subscribePrivateUserEventBus('user-1', 'message_created', listener)
    await flushAuthQueue()
    firstChannel._subscribe('SUBSCRIBED')
    const injected = debugEmitRealtimeChannelStatus('gugu:user:user-1:events', 'CLOSED')
    expect(injected).toMatchObject({ status: 'error', lastError: 'CLOSED' })
    linkBack()
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
    secondChannel._subscribe('SUBSCRIBED')
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'gugu:user:user-1:events', status: 'subscribed', lastError: null },
    ])
    const beforePayload = listRealtimeChannelRegistry()[0]
    expect(beforePayload).toMatchObject({ receivedBroadcastCount: 0 })
    secondChannel._broadcast('message_created', { payload: { id: 'message-after-recovery' } })
    expect(listener).toHaveBeenCalledWith({ payload: { id: 'message-after-recovery' } })
    expect(listRealtimeChannelRegistry()).toMatchObject([
      { id: 'rt-1', label: 'gugu:user:user-1:events', receivedBroadcastCount: 1 },
    ])
    expect(listRealtimeChannelRegistry()[0]).toMatchObject({
      lastBroadcastEvent: 'message_created',
      lastBroadcastPayloadJson: JSON.stringify({ payload: { id: 'message-after-recovery' } }),
      broadcastEventCounts: { message_created: 1 },
      lastBroadcastPayloadJsonByEvent: {
        message_created: JSON.stringify({ payload: { id: 'message-after-recovery' } }),
      },
    })
  })
  it('runs catch-up when a private user event bus listener joins an already subscribed bus', async () => {
    const firstSubscribed = vi.fn()
    const lateSubscribed = vi.fn()
    subscribePrivateUserEventBus('user-1', 'chat_meta_changed', vi.fn(), { onSubscribed: firstSubscribed })
    await flushAuthQueue()
    fakeChannel._subscribe('SUBSCRIBED')
    expect(firstSubscribed).toHaveBeenCalledTimes(1)
    subscribePrivateUserEventBus('user-1', 'message_created', vi.fn(), { onSubscribed: lateSubscribed })
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(fakeChannel.subscribe).toHaveBeenCalledTimes(1)
    expect(lateSubscribed).toHaveBeenCalledTimes(1)
  })
})
