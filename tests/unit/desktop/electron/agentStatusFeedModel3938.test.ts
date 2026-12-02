// #3938 The per-agent feed carries the bound session's model name: read when the agent binds and whenever the session
// says its model may have changed; one read at a time, a later read supersedes, a read that knows nothing keeps the last.
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusChange, SessionScope } from '../../../../apps/desktop/src/session/shared/core/sessions/sessionEvents'
import type { LifeView } from '../../../../apps/desktop/src/session/shared/core/sessions/session-life'

vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({ onSessionpageAgentProvisioned: () => () => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-session-agent', () => ({ guguAgentUserIdForSession: async (sessionId: string) => `agent-of-${sessionId}` }))

const logError = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ error: logError }) }))

const { AgentStatusFeed } = await import('../../../../apps/desktop/electron/sessionpage/agent-status-feed')

const change = (sessionId: string): AgentStatusChange => ({
  sessionId, projectId: 'p', reading: { status: 'idle', detail: null } as never, unseen: false,
  reviewGate: null, providerBlocker: null, statusSourceFault: null,
})

function harness() {
  const answers: Array<{ sessionId: string; resolve: (name: string | null) => void }> = []
  let statusCb: (c: AgentStatusChange) => void = () => {}
  let modelCb: (sessionId: string) => void = () => {}
  let sessionsGone: (scope: SessionScope) => void = () => {}
  let lifeChanged: (view: LifeView) => void = () => {}
  const lifecycle = new Map<string, LifeView>()
  const feed = new AgentStatusFeed()
  feed.attach({
    onAgentStatus: (cb) => { statusCb = cb; return () => {} },
    agentStatusSnapshot: async () => [],
    onSessionsGone: (cb) => { sessionsGone = cb; return () => {} },
    onSessionLifeView: (cb) => { lifeChanged = cb; return () => {} },
    sessionLifeStatusOf: (id) => lifecycle.get(id) ?? null,
    sessionModelName: (sessionId) => new Promise((resolve) => answers.push({ sessionId, resolve })),
    onSessionModelChanged: (cb) => { modelCb = cb; return () => {} },
  }, { env: {} })
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    feed, answers, flush,
    status: (id: string, data: Partial<AgentStatusChange> = {}) => statusCb({ ...change(id), ...data }),
    gone: (scope: SessionScope) => sessionsGone(scope),
    life: (view: LifeView) => { lifecycle.set(view.sessionId, view); lifeChanged(view) },
    modelChanged: (id: string) => modelCb(id),
  }
}

describe('#3938 agent status feed model name', () => {
  it('binding reads the model; the entry carries it once it answers', async () => {
    const h = harness()
    h.status('s1')
    await h.flush()
    expect(h.feed.get('agent-of-s1')?.modelName).toBeNull()
    expect(h.answers.map((a) => a.sessionId)).toEqual(['s1'])
    h.answers[0]!.resolve('Opus 5.5')
    await h.flush()
    expect(h.feed.get('agent-of-s1')?.modelName).toBe('Opus 5.5')
  })

  it('a model change re-reads; a read that knows nothing (null) keeps the last name', async () => {
    const h = harness()
    h.status('s1')
    await h.flush()
    h.answers[0]!.resolve('Opus 5.5')
    await h.flush()
    h.modelChanged('s1')
    await h.flush()
    h.answers[1]!.resolve(null)
    await h.flush()
    expect(h.feed.get('agent-of-s1')?.modelName).toBe('Opus 5.5')
    h.modelChanged('s1')
    await h.flush()
    h.answers[2]!.resolve('')
    await h.flush()
    expect(h.feed.get('agent-of-s1')?.modelName, 'it names no concrete model').toBe('')
  })

  it('reads go one at a time, and a read superseded before its turn never runs', async () => {
    const h = harness()
    h.status('s1')
    await h.flush()
    h.modelChanged('s1')
    h.modelChanged('s1')
    await h.flush()
    expect(h.answers.length, 'the first read is still out').toBe(1)
    h.answers[0]!.resolve('Opus 5.5')
    await h.flush()
    expect(h.answers.length, 'of the two queued reads only the newest runs').toBe(2)
    h.answers[1]!.resolve('Sonnet 5.5')
    await h.flush()
    expect(h.feed.get('agent-of-s1')?.modelName).toBe('Sonnet 5.5')
  })

  it('a model change of a session no agent is bound to reads nothing', async () => {
    const h = harness()
    h.modelChanged('unbound')
    await h.flush()
    expect(h.answers).toEqual([])
  })
})

describe('agent status publication', () => {
  it('deduplicates unchanged readings, keeps the latest activity, and versions removals', async () => {
    const h = harness()
    const listener = vi.fn()
    h.feed.subscribe(listener)
    const agent = 'agent-of-s1'
    h.status('s1', { activityAt: 2000 })
    await h.flush()
    const initial = h.feed.get(agent)
    expect(initial?.lastInteractedAt).toBe(new Date(2000).toISOString())
    expect(listener.mock.calls).toEqual([[agent, initial, null, 1]])

    h.status('s1', { activityAt: 1000 })
    h.status('s1')
    expect(listener).toHaveBeenCalledOnce()
    expect(h.feed.snapshot()).toEqual({ entries: [initial], version: 1 })

    h.gone({ sessionId: 's1' })
    h.gone({ sessionId: 's1' })
    expect(h.feed.snapshot()).toEqual({ entries: [], version: 2 })
    expect(listener.mock.calls).toEqual([[agent, initial, null, 1], [agent, null, initial, 2]])
  })

  it('publishes lifecycle transitions without waiting for another status reading', async () => {
    const h = harness()
    h.status('s1')
    await h.flush()
    const first = h.feed.get('agent-of-s1')
    expect(first?.life).toBeNull()
    const view: LifeView = {
      sessionId: 's1', kind: 'failed', stage: null, version: 1, pending: { count: 0, items: [] },
      hold: null, failure: null, lastExit: null, nativeSession: null, processExited: true,
    }
    h.life(view)
    expect(h.feed.get('agent-of-s1')).toMatchObject({
      reading: first?.reading, life: { kind: 'failed', stage: null, processExited: true },
    })
    expect(h.feed.snapshot().version).toBe(2)
    h.life({ ...view, version: 2 })
    expect(h.feed.snapshot().version).toBe(2)
  })

  it('reports one broken subscriber and still publishes to later subscribers', async () => {
    const h = harness()
    const failure = new Error('subscriber fixture')
    logError.mockClear()
    h.feed.subscribe(() => { throw failure })
    const next = vi.fn()
    h.feed.subscribe(next)

    h.status('s1')
    await h.flush()

    const entry = h.feed.get('agent-of-s1')
    expect(next).toHaveBeenCalledExactlyOnceWith('agent-of-s1', entry, null, 1)
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      { agentUserId: 'agent-of-s1', err: failure }, 'agent status feed listener threw',
    )
  })
})
