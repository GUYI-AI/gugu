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
const { authPushedListeners, openListeners } = vi.hoisted(() => ({
  authPushedListeners: new Set<() => void>(),
  openListeners: new Set<() => void>(),
}))
// The connection owner says when the socket opens; connectionRecovery.test.ts runs the same over the real client.
vi.mock('../../../../apps/desktop/src/lib/connection/connectionOwner', () => ({
  linkUp: () => true,
  onSocketOpen: (listener: () => void) => { openListeners.add(listener); return () => openListeners.delete(listener) },
  noteChannel: vi.fn(),
  noteJoining: vi.fn(),
  forgetChannel: vi.fn(),
  admitJoin: vi.fn((_topic: string, send: () => void) => send()),
}))
const socketOpens = () => openListeners.forEach((listener) => listener())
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
    await flushAuthQueue()
    expect(ensureRealtimeAuth).toHaveBeenCalledTimes(1)
    expect(fakeChannel.subscribe).toHaveBeenCalledTimes(1)
    vi.mocked(noteChannel).mockClear()
    fakeChannel._subscribe('SUBSCRIBED')
    expect(noteChannel).toHaveBeenCalledWith('chat:list:user-1', 'stood')
  })
  it('reports raw subscribe status to the owner before registry mapping', async () => {
    const onStatus = vi.fn()
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'device-rpc:dev-1', { onStatus })
    await flushAuthQueue()
    const error = new Error('socket closed')
    fakeChannel._subscribe('TIMED_OUT', error)
    expect(onStatus).toHaveBeenCalledWith('TIMED_OUT', error)
  })
  it('marks failures and releases owned channels through the same owner', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'agent:runtime')
    await flushAuthQueue()
    fakeChannel._subscribe('CHANNEL_ERROR', new Error('socket closed'))
    unsubscribeAuthenticatedRealtimeChannel(fakeChannel as never)
    expect(dataClient.removeChannel).toHaveBeenCalledWith(fakeChannel)
    await flushAuthQueue()
  })
  it('reports unexpected remote closed callbacks as realtime failures', async () => {
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list')
    await flushAuthQueue()
    fakeChannel._subscribe('CLOSED')
    socketOpens()
    expect(fakeChannel.unsubscribe, 'a channel the server closed is replaced').toHaveBeenCalledTimes(1)
  })
  it('says a channel cleanup failure out loud', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const removeError = new Error('remove boom')
    vi.mocked(dataClient.removeChannel).mockRejectedValue(removeError)
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'chat:list')
    await flushAuthQueue()
    fakeChannel._subscribe('SUBSCRIBED')
    unsubscribeAuthenticatedRealtimeChannel(fakeChannel as never)
    await flushAuthQueue()
    expect(dataClient.removeChannel).toHaveBeenCalledWith(fakeChannel)
    expect(said).toHaveBeenCalledWith('[Realtime] chat:list removeChannel failed', removeError)
    said.mockRestore()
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
    socketOpens()
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    unsubscribeAuthenticatedRealtimeChannel(ownerHandle)
    resolveRetryUnsub()
    await flushAuthQueue()
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(secondChannel.subscribe).not.toHaveBeenCalled()
  })
  // @@@one-channel-clock: Phoenix rejoins an errored channel itself; a channel the server closed is replaced on our clock,
  // which waits while the socket is down and goes when it opens.
  it('leaves an errored channel to Phoenix, and replaces one the server closed when the socket opens', async () => {
    vi.useFakeTimers()
    const firstChannel = makeFakeChannel()
    const secondChannel = makeFakeChannel()
    vi.mocked(dataClient.channel)
      .mockReturnValueOnce(firstChannel as never)
      .mockReturnValueOnce(secondChannel as never)
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:list'), 'chat:list')
    await flushAuthQueue()
    firstChannel._subscribe('CHANNEL_ERROR')
    vi.advanceTimersByTime(60_000)
    await flushAuthQueue()
    expect(firstChannel.unsubscribe).not.toHaveBeenCalled()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(false)
    firstChannel._subscribe('CLOSED')
    vi.advanceTimersByTime(60_000)
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    expect(firstChannel.unsubscribe).not.toHaveBeenCalled()
    socketOpens()
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
    secondChannel._subscribe('SUBSCRIBED')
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
    socketOpens()
    await flushAuthQueue()
    // nothing was queued for the socket to flush on its return: no leave, no second channel, no second join
    expect(channel.unsubscribe).not.toHaveBeenCalled()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(channel.subscribe).toHaveBeenCalledTimes(1)
    // the socket reopens and Phoenix's rejoin answers on the same channel
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    channel._subscribe('SUBSCRIBED')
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
    socketOpens()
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
    first._subscribe('CHANNEL_ERROR')
    vi.mocked(dataClient.realtime.isConnected).mockReturnValue(true)
    first._subscribe('SUBSCRIBED')
    first._subscribe('CHANNEL_ERROR', new Error('Unauthorized: You do not have permissions to read from this Channel topic'))
    first._subscribe('TIMED_OUT')
    expect(vi.mocked(noteChannel).mock.calls).toEqual([
      ['chat:g:head', 'fell'], ['chat:g:head', 'stood'], ['chat:g:head', 'refused'], ['chat:g:head', 'timed-out'],
    ])
    socketOpens()
    expect(first.unsubscribe, 'Phoenix rejoins a refused or timed-out channel; the socket opening does not replace it').not.toHaveBeenCalled()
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
    socketOpens()
    await flushAuthQueue()
    await flushAuthQueue()
    secondChannel._subscribe('SUBSCRIBED')
    unsubscribeAuthenticatedRealtimeChannel(ownerHandle)
    expect(dataClient.removeChannel).toHaveBeenCalledWith(secondChannel)
    await flushAuthQueue()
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
    for (const listener of authPushedListeners) listener()
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
  })
  it('does not subscribe when the owner has already released intent', async () => {
    const live = false
    subscribeAuthenticatedRealtimeChannel(fakeChannel as never, 'stale', { shouldSubscribe: () => live })
    await flushAuthQueue()
    expect(fakeChannel.subscribe).not.toHaveBeenCalled()
  })
  it('shares one private user event bus channel across removable listeners', async () => {
    const messageListener = vi.fn()
    const collabListener = vi.fn()
    const messageHandle = subscribePrivateUserEventBus('user-1', 'message_created', messageListener)
    const collabHandle = subscribePrivateUserEventBus('user-1', 'group_collab_changed', collabListener)
    await flushAuthQueue()
    expect(dataClient.channel).toHaveBeenCalledTimes(1)
    expect(fakeChannel.subscribe).toHaveBeenCalledTimes(1)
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
    firstChannel._subscribe('CLOSED')
    socketOpens()
    expect(firstChannel.unsubscribe).toHaveBeenCalledTimes(1)
    await flushAuthQueue()
    await flushAuthQueue()
    expect(secondChannel.subscribe).toHaveBeenCalledTimes(1)
    secondChannel._subscribe('SUBSCRIBED')
    secondChannel._broadcast('message_created', { payload: { id: 'message-after-recovery' } })
    expect(listener).toHaveBeenCalledWith({ payload: { id: 'message-after-recovery' } })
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
  it('a channel the server closed on a healthy socket is subscribed again, and its owner told that it stands', async () => {
    vi.useFakeTimers()
    const first = makeFakeChannel(), replacement = makeFakeChannel()
    vi.mocked(dataClient.channel).mockReturnValueOnce(first as never).mockReturnValueOnce(replacement as never)
    const onSubscribed = vi.fn()
    subscribeAuthenticatedRealtimeChannel(() => dataClient.channel('chat:g'), 'chat:g', { onSubscribed })
    await flushAuthQueue()
    first._subscribe('SUBSCRIBED')
    first._subscribe('CLOSED')
    await vi.advanceTimersByTimeAsync(999)
    expect(replacement.subscribe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(replacement.subscribe).toHaveBeenCalledTimes(1)
    replacement._subscribe('SUBSCRIBED')
    expect(onSubscribed).toHaveBeenCalledTimes(2)
  })
})
