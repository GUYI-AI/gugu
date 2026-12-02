import { afterEach, expect, it, vi } from 'vitest'
import {
  createDeviceRpcReplyEnvelope,
  createDeviceRpcRequestEnvelope,
  DEVICE_RPC_ALIVE,
  DEVICE_RPC_ATTACH,
  DEVICE_RPC_DETACHED,
  deviceRpcAskerChannelName,
} from '@gugu/core/cloud/deviceRpcProtocol'
import type { DeviceRpcAskerContext, PublishDeviceRpcEvent, PublishDeviceRpcReply } from '@gugu/core/cloud/deviceRpcResponder'
import { MIN_CLIENT_PROTOCOL, REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { createDeviceRpcAskers } from '../../../../apps/desktop/electron/device-rpc-askers'
import { _resetElectronRealtimeChannelRegistryForTesting } from '../../../../apps/desktop/electron/realtime-channel'

const DEVICE = 'fixture-device'
const ASKER = 'fixture-asker'
const OWNER = 'fixture-owner'

class FixtureChannel {
  receive?: (payload: unknown) => void
  status?: (status: string, error?: Error) => void

  on(_kind: 'broadcast', _filter: { event: string }, receive: (payload: unknown) => void) {
    this.receive = receive
    return this
  }

  subscribe(status: (status: string, error?: Error) => void) {
    this.status = status
    return this
  }

  send = vi.fn(async (_message: { type: 'broadcast'; event: string; payload: unknown }) => 'ok')

  payloads() {
    return this.send.mock.calls.map(([message]) => message.payload)
  }
}

function fixture() {
  const channel = new FixtureChannel()
  const removeChannel = vi.fn(async (_channel: FixtureChannel) => undefined)
  const channelFor = vi.fn(() => channel)
  const replyShared = vi.fn<PublishDeviceRpcReply>()
  const detached = vi.fn()
  const handle = vi.fn(async (_payload: unknown, reply: PublishDeviceRpcReply, event: PublishDeviceRpcEvent, context: DeviceRpcAskerContext) => {
    context.onDetached(detached)
    void reply({ type: 'fixture.read:reply', request_id: 'read', result: { value: 'sample' } })
    void event({ type: 'fixture.frame', seq: 1 })
  })
  let now = 0
  const askers = createDeviceRpcAskers({
    supabase: {
      realtime: { setAuth: vi.fn(async () => undefined), isConnected: () => true, connect: vi.fn() },
      channel: channelFor,
      removeChannel,
    },
    deviceId: DEVICE,
    handle,
    replyShared,
    limits: { maxAskers: 2, idleMs: 50, queueFrames: 4, queueChars: 4_096 },
    now: () => now,
    detachGraceMs: 0,
  })
  return { askers, channel, channelFor, removeChannel, replyShared, detached, handle, setNow: (value: number) => { now = value } }
}

function attachRequest(id: string, protocol: number = REMOTE_PROTOCOL_VERSION) {
  return createDeviceRpcRequestEnvelope(DEVICE_RPC_ATTACH, id, OWNER, { asker: ASKER, protocol })
}

afterEach(_resetElectronRealtimeChannelRegistryForTesting)

it('buffers attachment replies in order until the asker channel subscribes', async () => {
  const f = fixture()
  f.askers.attach(attachRequest('first'))
  f.askers.attach(attachRequest('second'))
  f.askers.alive()

  expect(f.channelFor).toHaveBeenCalledExactlyOnceWith(deviceRpcAskerChannelName(DEVICE, ASKER), {
    config: { private: true, broadcast: { self: false, ack: true } },
  })
  expect(f.askers.ids()).toEqual([ASKER])
  expect(f.channel.payloads()).toEqual([])
  await vi.waitFor(() => expect(f.channel.status).toBeDefined())
  f.channel.status?.('SUBSCRIBED')
  f.askers.alive()

  const attached = { result: { attached: true, protocol: REMOTE_PROTOCOL_VERSION } }
  expect(f.channel.payloads()).toEqual([
    createDeviceRpcReplyEnvelope(DEVICE_RPC_ATTACH, 'first', attached),
    createDeviceRpcReplyEnvelope(DEVICE_RPC_ATTACH, 'second', attached),
    { type: DEVICE_RPC_ALIVE },
  ])
  expect(f.replyShared).not.toHaveBeenCalled()
  f.askers.dispose()
  await vi.waitFor(() => expect(f.removeChannel).toHaveBeenCalledExactlyOnceWith(f.channel))
})

it('publishes replies and events on the same channel and detaches when the request age reaches the idle limit', async () => {
  const f = fixture()
  f.askers.attach(attachRequest('attach'))
  await vi.waitFor(() => expect(f.channel.status).toBeDefined())
  f.channel.status?.('SUBSCRIBED')
  f.setNow(20)
  const request = createDeviceRpcRequestEnvelope('fixture.read', 'read', OWNER, {})
  f.channel.receive?.(request)

  expect(f.handle).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function), expect.any(Function), expect.objectContaining({ id: ASKER }))
  expect(f.channel.payloads().slice(1)).toEqual([
    { type: 'fixture.read:reply', request_id: 'read', result: { value: 'sample' } },
    { type: 'fixture.frame', seq: 1 },
  ])
  f.setNow(69)
  f.askers.sweep()
  expect(f.detached).not.toHaveBeenCalled()
  f.setNow(70)
  f.askers.sweep()
  expect(f.detached).toHaveBeenCalledTimes(1)
  expect(f.askers.ids()).toEqual([])
  expect(f.channel.payloads().at(-1)).toEqual({ type: DEVICE_RPC_DETACHED, reason: 'idle' })
  await vi.waitFor(() => expect(f.removeChannel).toHaveBeenCalledExactlyOnceWith(f.channel))
})

it('answers an outdated client on the shared channel without opening an asker channel', () => {
  const f = fixture()
  f.askers.attach(attachRequest('old', MIN_CLIENT_PROTOCOL - 1))

  expect(f.replyShared).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    request_id: 'old', error: expect.objectContaining({ code: 'client_outdated' }),
  }))
  expect(f.channelFor).not.toHaveBeenCalled()
  expect(f.askers.ids()).toEqual([])
})
