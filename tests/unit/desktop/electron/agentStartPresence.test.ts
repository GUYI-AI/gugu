import { expect, it, vi } from 'vitest'
import { createAgentRuntimeStateWriter } from '@gugu/core/cloud/agentRuntimeStateReporter'
import { parseAgentPresencePayload } from '@gugu/core/cloud/agentPresenceProtocol'
import { createAgentRuntimeStatePublisher, publishedStatusOf } from '@gugu/core/cloud/deviceRuntimeSweep'
import type { LifeStatus } from '@shared/core/sessions/session-life'
import type { AgentStatusChange } from '@shared/core/sessions/sessionEvents'
import { AgentStatusFeed } from '../../../../apps/desktop/electron/sessionpage/agent-status-feed'
import { createSessionpageDeliveryBridge, SessionpageLocalDeliveryRouter } from '../../../../apps/desktop/electron/sessionpage/session-injection'

vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({ onSessionpageAgentProvisioned: () => () => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-session-agent', () => ({ guguAgentUserIdForSession: async () => 'agent' }))

it('publishes lifecycle edges with a steady work reading, even when the engine reattaches without replay', async () => {
  const feed = new AgentStatusFeed()
  let life: LifeStatus = { kind: 'starting', stage: null, resumes: false }
  let changed = (_event: { sessionId: string }) => {}
  const change: AgentStatusChange = {
    sessionId: 'task', projectId: 'project', reading: { status: 'idle', detail: 'plain', running: false, background: null },
    unseen: false, reviewGate: null, providerBlocker: null, statusSourceFault: null,
  }
  feed.attach({
    onAgentStatus: () => () => {}, agentStatusSnapshot: async () => [change], onSessionsGone: () => () => {},
    onSessionLifeView: cb => { changed = event => cb({ ...event, ...life } as Parameters<typeof cb>[0]); return () => {} },
    sessionLifeStatusOf: () => life, sessionModelName: async () => null, onSessionModelChanged: () => () => {},
  }, { env: {} })
  const bridge = createSessionpageDeliveryBridge(new SessionpageLocalDeliveryRouter([]), { agentStatus: feed })
  const writes: Record<string, unknown>[] = []
  const write = createAgentRuntimeStateWriter({ rpc: async (_fn, args) => { writes.push(args); return { error: null } } })
  const publish = createAgentRuntimeStatePublisher()
  const report = () => publish(() => {
    const value = publishedStatusOf(bridge.agentStatus!('agent'), null, null, bridge.agentStartPhase!('agent'))
    return { agentUserId: 'agent', activityStatus: value.activityStatus, agentStatus: value.reading?.status,
      agentStatusDetail: value.reading?.detail, startPhase: value.startPhase }
  }, write)
  try {
    await vi.waitFor(() => expect(feed.get('agent')).toBeTruthy())
    await report()
    const edge = vi.fn()
    const off = bridge.onAgentStatusChanged!(edge)
    for (const kind of ['ready', 'starting', 'ready', 'starting', 'failed'] as const) {
      life = { kind, stage: null, resumes: true }
      changed({ sessionId: 'task' })
      expect(edge).toHaveBeenCalledWith('agent')
      edge.mockClear()
      await report()
      expect(await report()).toBe(false)
    }
    life = { ...life, awaitsPerson: true }
    changed({ sessionId: 'task' })
    await report()
    off()
    expect(writes.map(args => args.p_agent_start_phase ?? null)).toEqual(['starting', null, 'resuming', null, 'resuming', 'failed', null])
    for (const args of writes) {
      expect(args).toMatchObject({ p_agent_status: 'idle', p_agent_status_detail: 'plain', p_activity_status: 'idle' })
    }
  } finally { feed.dispose() }
})

it('ignores unknown display phases and still rejects an invalid base reading', () => {
  const raw = { agent_user_id: 'agent', updated_at: '2026-01-02T00:00:00Z', account_status: 'active', agent_status: 'idle', agent_status_detail: 'plain' }
  expect(parseAgentPresencePayload({ ...raw, agent_start_phase: 'unknown' })).toEqual(parseAgentPresencePayload(raw))
  expect(parseAgentPresencePayload({ ...raw, agent_status: 'resuming' })).toBeNull()
})
