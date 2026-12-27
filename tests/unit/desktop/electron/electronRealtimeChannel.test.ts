import { afterEach, expect, it, vi } from 'vitest'
import {
  _resetElectronRealtimeChannelRegistryForTesting,
  listElectronRealtimeChannelRegistry,
  pauseElectronRealtimeChannels,
  reconnectElectronRealtimeChannels,
  subscribeAuthenticatedElectronRealtimeChannel,
  type ElectronManagedRealtimeChannel,
} from '../../../../apps/desktop/electron/realtime-channel'

type StatusCallback = Parameters<ElectronManagedRealtimeChannel['subscribe']>[0]

function physicalChannel(onSubscribe?: (callback: StatusCallback) => void) {
  const subscribe = vi.fn((callback: StatusCallback): ElectronManagedRealtimeChannel => {
    onSubscribe?.(callback)
    return channel
  })
  const unsubscribe = vi.fn(async () => undefined)
  const channel = { subscribe, unsubscribe }
  return channel
}

function realtimeClient() {
  return {
    realtime: { setAuth: vi.fn(async () => undefined), isConnected: vi.fn(() => true), connect: vi.fn() },
    removeChannel: vi.fn(async (_channel: ElectronManagedRealtimeChannel) => undefined),
  }
}

afterEach(_resetElectronRealtimeChannelRegistryForTesting)

it('removes a one-shot channel that fails synchronously after subscribe returns', async () => {
  const client = realtimeClient()
  const error = new Error('join rejected')
  const channel = physicalChannel(callback => {
    callback('CHANNEL_ERROR', error)
    expect(client.removeChannel).not.toHaveBeenCalled()
  })
  const onStatus = vi.fn()
  const dispose = await subscribeAuthenticatedElectronRealtimeChannel(client, channel, {
    label: 'one shot', onStatus, unsubscribeOnStatus: status => status === 'CHANNEL_ERROR',
  })
  expect(onStatus).toHaveBeenCalledExactlyOnceWith('CHANNEL_ERROR', error)
  expect(client.removeChannel).toHaveBeenCalledExactlyOnceWith(channel)
  expect(listElectronRealtimeChannelRegistry()).toEqual([])
  await dispose()
  expect(client.removeChannel).toHaveBeenCalledTimes(1)
})

it('discards authentication completed while paused and subscribes a replacement on explicit resume', async () => {
  const client = realtimeClient()
  const firstAuth = Promise.withResolvers<void>()
  client.realtime.setAuth.mockImplementationOnce(async () => { await firstAuth.promise; return undefined })
  const first = physicalChannel()
  const replacement = physicalChannel(callback => callback('SUBSCRIBED'))
  const createChannel = vi.fn(() => replacement)
  const onUnavailable = vi.fn()
  const opening = subscribeAuthenticatedElectronRealtimeChannel(client, first, {
    label: 'persistent', createChannel, onUnavailable,
  })
  expect(onUnavailable).toHaveBeenCalledTimes(1)
  const allowResume = pauseElectronRealtimeChannels()
  firstAuth.resolve()
  const dispose = await opening
  expect(onUnavailable).toHaveBeenCalledTimes(2)
  expect(first.subscribe).not.toHaveBeenCalled()
  expect(createChannel).not.toHaveBeenCalled()
  allowResume()
  await reconnectElectronRealtimeChannels()
  expect(first.unsubscribe).toHaveBeenCalledOnce()
  expect(client.realtime.setAuth).toHaveBeenCalledTimes(2)
  expect(replacement.subscribe).toHaveBeenCalledOnce()
  expect(listElectronRealtimeChannelRegistry()).toMatchObject([{ status: 'subscribed', lastError: null }])
  await dispose()
  expect(client.removeChannel).toHaveBeenCalledExactlyOnceWith(replacement)
})

it('calls onJoined on the first join and again after every rejoin, never on a failed join', async () => {
  const client = realtimeClient()
  let dropFirst: StatusCallback | undefined
  const first = physicalChannel(callback => { dropFirst = callback; callback('SUBSCRIBED') })
  const replacement = physicalChannel(callback => callback('SUBSCRIBED'))
  const onJoined = vi.fn()
  const dispose = await subscribeAuthenticatedElectronRealtimeChannel(client, first, {
    label: 'persistent', createChannel: () => replacement, onJoined,
  })
  expect(onJoined).toHaveBeenCalledExactlyOnceWith(false)
  dropFirst?.('CHANNEL_ERROR', new Error('socket dropped'))
  expect(onJoined).toHaveBeenCalledOnce()
  await reconnectElectronRealtimeChannels()
  expect(replacement.subscribe).toHaveBeenCalledOnce()
  expect(onJoined.mock.calls).toEqual([[false], [true]])
  await dispose()
})
