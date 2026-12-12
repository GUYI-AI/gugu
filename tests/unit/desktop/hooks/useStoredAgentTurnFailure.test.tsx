// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useStoredAgentTurnFailure } from '../../../../apps/desktop/src/hooks/useStoredAgentTurnFailure'
import { readAgentTurnFailureDismissals } from '../../../../apps/desktop/src/lib/agents/agentTurnFailureDismissals'
import { followRendererSession } from '../../../../apps/desktop/src/lib/replica'
import type {
  readStoredAgentTurnFailures,
  StoredAgentTurnFailure,
  StoredFailureScope,
} from '../../../../apps/desktop/src/lib/storedAgentTurnFailures'
import { createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

const fixture = vi.hoisted(() => ({
  read: vi.fn<typeof readStoredAgentTurnFailures>(),
  onEvent: null as ((payload: unknown) => void) | null,
  unsubscribe: vi.fn(),
}))

vi.mock('../../../../apps/desktop/src/lib/storedAgentTurnFailures', () => ({ readStoredAgentTurnFailures: fixture.read }))
vi.mock('../../../../apps/desktop/src/lib/realtimeChannel', async original => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/realtimeChannel')>(),
  subscribePrivateUserEventBus: (userId: string, eventName: string, onEvent: (payload: unknown) => void) => {
    fixture.onEvent = onEvent
    return { userId, eventName, listenerId: 1 }
  },
  unsubscribePrivateUserEventBus: fixture.unsubscribe,
}))

const owner = 'failure-fixture'
const thread = { chatId: 'project-chat', threadRootId: 'thread-a' }
const failure = {
  agentUserId: 'agent-a',
  commandId: 'command-a',
  reason: 'generic',
  at: 1,
  revision: 'v1',
} satisfies StoredAgentTurnFailure

let harness: ReturnType<typeof createReactHarness>
let current: ReturnType<typeof useStoredAgentTurnFailure>

function Probe({ scope, ids }: { scope: StoredFailureScope; ids: readonly string[] }) {
  current = useStoredAgentTurnFailure(scope, ids)
  return null
}

beforeEach(() => {
  harness = createReactHarness()
  fixture.onEvent = null
  fixture.unsubscribe.mockClear()
  fixture.read.mockReset().mockResolvedValue({ failures: [failure], recovered: [] })
})

afterEach(() => {
  harness.cleanup()
  followRendererSession('SIGNED_OUT', null)
  window.localStorage.removeItem(`gugu.agent-turn-failure-dismissed.${owner}`)
})

async function emit(payload: unknown) {
  const listener = fixture.onEvent
  if (!listener) throw new Error('No realtime failure subscription')
  await act(async () => listener(payload))
}

it('persists a dismissal and clears it only after settlement in the matching thread', async () => {
  await renderWithAppProviders(harness, <Probe scope={thread} ids={['agent-b', 'agent-a', 'agent-a']} />, { auth: { id: owner } })
  await waitForCondition(() => current.failure?.commandId === failure.commandId, 'stored failure was shown')
  expect(fixture.read).toHaveBeenCalledExactlyOnceWith(thread, ['agent-a', 'agent-b'])
  await act(async () => current.dismiss(failure.commandId))
  expect(current.failure).toBeNull()
  expect(readAgentTurnFailureDismissals(owner)[failure.commandId]?.revision).toBe(failure.revision)

  const settlement = { id: failure.commandId, status: 'done', agent_user_id: 'agent-a', chat_id: thread.chatId }
  await emit({ ...settlement, thread_root_id: 'thread-b' })
  expect(fixture.read).toHaveBeenCalledTimes(1)
  expect(readAgentTurnFailureDismissals(owner)[failure.commandId]?.revision).toBe(failure.revision)

  fixture.read.mockResolvedValue({ failures: [], recovered: ['agent-a'] })
  await emit({ ...settlement, thread_root_id: thread.threadRootId })
  await waitForCondition(() => fixture.read.mock.calls.length === 2, 'matching settlement refreshed stored status')
  expect(readAgentTurnFailureDismissals(owner)).toEqual({})
})

it('rereads only the watched agents on the cross-chat surface', async () => {
  await renderWithAppProviders(harness, <Probe scope="any-chat" ids={['agent-a']} />, { auth: { id: owner } })
  await waitForCondition(() => current.failure?.revision === 'v1', 'first revision was shown')
  expect(fixture.read).toHaveBeenCalledExactlyOnceWith('any-chat', ['agent-a'])
  await emit({ agent_user_id: 'agent-b', status: 'error' })
  expect(fixture.read).toHaveBeenCalledTimes(1)

  fixture.read.mockResolvedValue({ failures: [{ ...failure, revision: 'v2' }], recovered: [] })
  await emit({ agent_user_id: 'agent-a', status: 'error' })
  await waitForCondition(() => current.failure?.revision === 'v2', 'new failure revision was shown')
  expect(fixture.read).toHaveBeenCalledTimes(2)
  await harness.render(null)
  expect(fixture.unsubscribe).toHaveBeenCalledExactlyOnceWith({ userId: owner, eventName: 'agent_deliver_changed', listenerId: 1 })
})
