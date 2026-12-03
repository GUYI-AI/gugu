import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchSessionSendQueues } from '../../../../apps/desktop/src/lib/sessionSendQueueHost'

const fixture = vi.hoisted(() => ({
  state: {
    accountId: 'owner',
    valid: vi.fn(() => true),
    rows: [{ accountId: 'owner', deviceId: 'host', sessionId: 'task', sendQueue: { order: 0 } }],
  },
  refresh: () => {},
  lifeChanged: (_view: { sessionId: string }) => {},
  replicaChanged: () => {},
  stopLife: vi.fn(),
  unsubscribe: vi.fn(),
  replicaDisposed: vi.fn(async () => {}),
  snapshot: {
    lifecycle: 'ready',
    activeTurnId: null as string | null,
    queuedPrompts: [],
    lastTurnOutcome: 'stopped',
    lastStopReason: 'end_turn',
  },
  lifeView: vi.fn(),
  getClient: vi.fn(),
  openReplica: vi.fn(),
  history: vi.fn(),
  release: vi.fn(),
}))

vi.mock('@gugu/session-wire', async (importOriginal) => ({
  ...await importOriginal<typeof import('@gugu/session-wire')>(),
  ReplicaState: class {
    ready = Promise.resolve()
    current = () => fixture.snapshot
    dispose = fixture.replicaDisposed
    onGone() {}
    onChange(callback: () => void) { fixture.replicaChanged = callback }
  },
}))
vi.mock('../../../../apps/desktop/src/lib/outbox/kinds/sessionInput', () => ({
  releaseQueuedSessionInput: fixture.release,
  state: () => fixture.state,
  subscribeSessionInputs: (refresh: () => void) => {
    fixture.refresh = refresh
    return fixture.unsubscribe
  },
}))
vi.mock('@/session/renderer/lib/acp/runtime-client', () => ({ getAcpRuntimeClient: fixture.getClient }))
vi.mock('@/session/renderer/lib/ipc', () => ({
  onMachineEvent: (_machine: string, _channel: string, callback: typeof fixture.lifeChanged) => {
    fixture.lifeChanged = callback
    return fixture.stopLife
  },
  rpcOn: () => ({ sessions: { lifeView: fixture.lifeView } }),
}))

const historyResult = { success: true, data: { turns: [{ id: 'finished-turn' }] } }
let stop: () => void
beforeEach(() => {
  vi.clearAllMocks()
  fixture.snapshot.activeTurnId = null
  fixture.lifeView.mockResolvedValue({ kind: 'ready', hold: null })
  fixture.getClient.mockResolvedValue({ session: { state: fixture.openReplica }, getHistory: fixture.history })
  fixture.history.mockResolvedValue(historyResult)
})
afterEach(() => stop?.())

it('opens a replica when the held session becomes ready, then releases only after its turn ends', async () => {
  fixture.lifeView.mockResolvedValueOnce({ kind: 'ready', hold: { reason: 'restart' } })
  fixture.snapshot.activeTurnId = 'active-turn'
  stop = watchSessionSendQueues('owner', () => 'local-device')
  await vi.waitFor(() => expect(fixture.lifeView).toHaveBeenCalledWith('task'))
  expect(fixture.getClient).toHaveBeenCalledExactlyOnceWith('host')
  expect(fixture.openReplica).not.toHaveBeenCalled()

  fixture.lifeChanged({ sessionId: 'other-task' })
  expect(fixture.lifeView).toHaveBeenCalledTimes(1)
  fixture.lifeChanged({ sessionId: 'task' })
  await vi.waitFor(() => expect(fixture.openReplica).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task' }, 'state'))
  expect(fixture.history).not.toHaveBeenCalled()

  fixture.snapshot.activeTurnId = null
  fixture.replicaChanged()
  await vi.waitFor(() => expect(fixture.release).toHaveBeenCalledExactlyOnceWith(
    'task', historyResult.data.turns, undefined, false, expect.any(Function),
  ))
  const allowRelease = fixture.release.mock.lastCall![4]
  expect(allowRelease()).toBe(true)
  stop()
  expect(allowRelease()).toBe(false)
  expect(fixture.stopLife).toHaveBeenCalledTimes(1)
  expect(fixture.replicaDisposed).toHaveBeenCalledTimes(1)
})

it('discards an in-flight history result when another queue refresh requests a fresh check', async () => {
  const first = Promise.withResolvers<typeof historyResult>()
  fixture.history.mockReturnValueOnce(first.promise)
  stop = watchSessionSendQueues('owner', () => 'host')
  await vi.waitFor(() => expect(fixture.history).toHaveBeenCalledTimes(1))
  expect(fixture.getClient).toHaveBeenCalledExactlyOnceWith(null)

  fixture.refresh()
  first.resolve({ success: true, data: { turns: [{ id: 'stale-turn' }] } })
  await vi.waitFor(() => expect(fixture.release).toHaveBeenCalledExactlyOnceWith(
    'task', historyResult.data.turns, undefined, false, expect.any(Function),
  ))
  expect(fixture.history).toHaveBeenCalledTimes(2)
  expect(fixture.openReplica).toHaveBeenCalledTimes(1)
})
