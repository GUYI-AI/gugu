// A failed start its person stopped reaches the sidebar as stopped: the per-agent feed and its renderer bridge carry the
// lifecycle's awaitsPerson, so displayStatus composes the writer's idle instead of the failure's error.
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusChange } from '../../../../apps/desktop/src/session/shared/core/sessions/sessionEvents'
import type { LifeStatus } from '../../../../apps/desktop/src/session/shared/core/sessions/session-life'

const local = vi.hoisted(() => new Map<string, unknown>())
const ipc = vi.hoisted(() => ({ event: (_value: unknown) => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({ onSessionpageAgentProvisioned: () => () => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-session-agent', () => ({ guguAgentUserIdForSession: async (sessionId: string) => `agent-of-${sessionId}` }))
vi.mock('../../../../apps/desktop/src/lib/agentPresenceStore', () => ({ setLocalAgentStatus: (id: string, value: unknown) => local.set(id, value) }))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({
  desktopIpc: () => ({ eventOn: (_name: string, cb: (value: unknown) => void) => { ipc.event = cb }, invoke: async () => ({ version: 0, entries: [] }) }),
}))

const { AgentStatusFeed } = await import('../../../../apps/desktop/electron/sessionpage/agent-status-feed')
const { installAgentStatusFeedBridge } = await import('../../../../apps/desktop/src/lib/agents/agentStatusFeedBridge')
const { displayStatus } = await import('../../../../apps/desktop/src/session/shared/core/sessions/session-life')

describe('a failed start its person stopped', () => {
  it('reads stopped through the feed and the renderer bridge, and error while it still waits unstopped', async () => {
    let life: LifeStatus = { kind: 'failed', stage: null }
    let statusCb: (c: AgentStatusChange) => void = () => {}
    let lifeCb: (view: { sessionId: string }) => void = () => {}
    const feed = new AgentStatusFeed()
    feed.attach({
      onAgentStatus: (cb) => { statusCb = cb; return () => {} },
      agentStatusSnapshot: async () => [],
      onSessionsGone: () => () => {},
      onSessionLifeView: (cb) => { lifeCb = cb as never; return () => {} },
      sessionLifeStatusOf: () => life,
      sessionModelName: async () => null,
      onSessionModelChanged: () => () => {},
    }, { env: {} })
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
    const status = (s: 'idle' | 'error') => statusCb({ sessionId: 's1', projectId: 'p', reading: { status: s, detail: null, running: false, background: null },
      unseen: false, reviewGate: null, providerBlocker: null, statusSourceFault: null })
    installAgentStatusFeedBridge()
    let version = 0
    const shown = () => {
      const entry = feed.get('agent-of-s1')!
      ipc.event({ agentUserId: 'agent-of-s1', entry, version: ++version })
      const seen = local.get('agent-of-s1') as { life: LifeStatus; reading: { status: 'idle' | 'error' } }
      return displayStatus(seen.life, seen.reading.status)
    }

    status('error'); await flush()
    expect(shown()).toBe('error')
    // The person stops it: the hold now awaits the person and the writer settles the error to idle.
    life = { ...life, awaitsPerson: true }; lifeCb({ sessionId: 's1' }); status('idle'); await flush()
    expect(feed.get('agent-of-s1')?.life).toMatchObject({ kind: 'failed', awaitsPerson: true })
    expect(shown()).toBe('idle')
  })
})
