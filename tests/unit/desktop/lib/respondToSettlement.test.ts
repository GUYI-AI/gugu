// @vitest-environment jsdom
// Answering a card in a session is one call by device id: this computer is answered over IPC, any other machine over its
// host link. The caller does not say which. Before this computer knows its own id, the answer is refused in its own words.
import { beforeEach, expect, it, vi } from 'vitest'

const D = '../../../../apps/desktop/src'
const calls = vi.hoisted(() => [] as Array<{ via: string; channel: string }>)
const identity = vi.hoisted(() => ({ here: 'this-computer' as string | null }))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => true }))
vi.mock('../../../../apps/desktop/src/store/thisDevice', () => ({ thisDeviceId: { fetch: async () => identity.here }, useThisDeviceId: () => identity.here }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/machine-clients', async original => ({ ...await original<object>(),
  machineClient: (deviceId: string) => ({ api: { invoke: async (channel: string) => { calls.push({ via: `link:${deviceId}`, channel }); return { ok: true, value: { accepted: true } } } } }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async original => {
  const real = await original<typeof import('../../../../apps/desktop/src/session/renderer/lib/ipc')>()
  const { createRPCClient } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/rpc')
  const ipc = async (channel: string) => { calls.push({ via: 'ipc', channel }); return { ok: true, value: { accepted: true } } }
  return { ...real,
    rpcOn: (machine: string | null) => machine ? real.rpcOn(machine) : createRPCClient(ipc),
  }
})

const { respondToSettlement } = await import(`${D}/lib/sessionpageRpc`)
const { sessionTimelineClient } = await import(`${D}/components/session-watch/sessionTimelineClient`)
const input = { conversationId: 's1', itemId: 'agent-question:q1', kind: 'question' as const, answers: [{ selected: ['a'] }] }

beforeEach(() => { calls.length = 0; identity.here = 'this-computer' })

it('a session of another machine is answered over that machine\'s host link', async () => {
  await respondToSettlement('other-machine', input)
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

it('before this computer knows its own id, the answer is refused as such and nothing is sent', async () => {
  identity.here = null
  await expect(respondToSettlement('this-computer', input)).rejects.toThrow('has not finished identifying itself')
  expect(calls).toEqual([])
})
