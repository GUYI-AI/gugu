// @vitest-environment jsdom
// One door to a machine by its device id: this computer is answered over IPC, any other machine over its host link.
// The caller does not say which; answering a card in a session (`respondToSettlement`) is the same call either way.
import { beforeEach, expect, it, vi } from 'vitest'

const D = '../../../../apps/desktop/src'
const calls = vi.hoisted(() => [] as Array<{ via: string; channel: string }>)
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => true }))
vi.mock('../../../../apps/desktop/src/store/thisDevice', () => ({ thisDeviceId: { fetch: async () => 'this-computer' }, useThisDeviceId: () => 'this-computer' }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/machine-clients', async original => ({ ...await original<object>(),
  machineClient: (deviceId: string) => ({ api: { invoke: async (channel: string) => { calls.push({ via: `link:${deviceId}`, channel }); return { ok: true, value: { accepted: true } } } } }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async original => {
  const real = await original<typeof import('../../../../apps/desktop/src/session/renderer/lib/ipc')>()
  const { createRPCClient } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/rpc')
  const ipc = async (channel: string) => { calls.push({ via: 'ipc', channel }); return { ok: true, value: { accepted: true } } }
  return { ...real,
    invokeOnMachine: (machine: string | null, channel: string) => machine ? Promise.reject(new Error('unexpected machine')) : ipc(channel),
    rpcOn: (machine: string | null) => machine ? real.rpcOn(machine) : createRPCClient(ipc),
  }
})

const { rpcFor, respondToSettlement } = await import(`${D}/lib/sessionpageRpc`)
const { sessionTimelineClient } = await import(`${D}/components/session-watch/sessionTimelineClient`)
const input = { conversationId: 's1', itemId: 'agent-question:q1', kind: 'question' as const, answers: [{ selected: ['a'] }] }

beforeEach(() => { calls.length = 0 })

it('rpcFor(this computer) is answered over IPC, never its own host link', async () => {
  await rpcFor('this-computer').sessionTimeline.sessionRespond(input)
  expect(calls).toEqual([{ via: 'ipc', channel: 'sessionTimeline.sessionRespond' }])
})

it('rpcFor(another machine) goes over that machine\'s host link', async () => {
  await rpcFor('other-machine').sessionTimeline.sessionRespond(input)
  expect(calls).toEqual([{ via: 'link:other-machine', channel: 'sessionTimeline.sessionRespond' }])
})

it('answering a card in a session of this computer, by its device id, is answered over IPC', async () => {
  await respondToSettlement('this-computer', input)
  expect(calls).toEqual([{ via: 'ipc', channel: 'sessionTimeline.sessionRespond' }])
})

it('both timeline clients answer through the one device-addressed call: this computer over IPC, another over its link', async () => {
  await sessionTimelineClient(true).respondToSettlement('this-computer', input)
  await sessionTimelineClient(false).respondToSettlement('this-computer', input)
  await sessionTimelineClient(true).respondToSettlement('other-machine', input)
  expect(calls.map(call => call.via)).toEqual(['ipc', 'ipc', 'link:other-machine'])
})
