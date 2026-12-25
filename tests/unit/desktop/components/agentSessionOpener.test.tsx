// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAgentSessionOpener } from '../../../../apps/desktop/src/components/session-watch/useAgentSessionRow'
import { publishAgentSessions } from '../../../../apps/desktop/src/session/renderer/features/sessions/stores/agent-sessions-bridge'
import { createNode, createReactHarness } from '../../../support/testHarness'

const state = vi.hoisted(() => ({ phone: false, follow: vi.fn(), rows: [] as object[] }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => state.phone }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink: state.follow }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryRows: () => state.rows, useLiveDeviceSessions: () => undefined,
}))

let harness: ReturnType<typeof createReactHarness>
let opener: ReturnType<typeof useAgentSessionOpener>
function Probe() { opener = useAgentSessionOpener(); return null }
const row = (sessionId: string, lastInteractedAt: string) => ({ session: { conversationId: sessionId, projectId: 'p', agent: { userId: 'on-phone' }, lastInteractedAt } })

beforeEach(() => { harness = createReactHarness(); state.phone = false; state.rows = []; state.follow.mockClear() })
afterEach(() => { harness.cleanup(); act(() => publishAgentSessions(new Map())) })

it('offers an agent only when this computer knows a session of it, and opens that session', async () => {
  await harness.render(createNode(Probe, {}))
  expect(opener('mine')).toBeUndefined()
  await act(async () => publishAgentSessions(new Map([['mine', { projectId: 'p', sessionId: 's1' }]])))
  expect(opener('someone-elses')).toBeUndefined()
  opener('mine')!()
  expect(state.follow).toHaveBeenCalledWith({ kind: 'session', sessionId: 's1' })
})

it("on a phone takes the agent's most recently used session from the session directory", async () => {
  state.phone = true
  state.rows = [row('old', '2026-01-01'), row('new', '2026-02-01')]
  await harness.render(createNode(Probe, {}))
  expect(opener('mine')).toBeUndefined()
  opener('on-phone')!()
  expect(state.follow).toHaveBeenCalledWith({ kind: 'session', sessionId: 'new' })
})
