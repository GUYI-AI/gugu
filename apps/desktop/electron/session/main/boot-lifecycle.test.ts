import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ inventoried: Promise.withResolvers<void>(), cleanup: vi.fn(async () => {}), probe: vi.fn(async () => {}), sampler: vi.fn(async () => {}) }))
vi.mock('electron', () => ({ session: { defaultSession: {} } }))
vi.mock('../../foundation/egress/harness-proxy', () => ({ resolveSystemProxy: vi.fn() }))
vi.mock('./core/agents/agent-homes', () => ({ initializeAgentHomeUpgrade: vi.fn() }))
vi.mock('@main/core/sessions/session-life', () => ({ installSessionLife: vi.fn() }))
vi.mock('@main/core/sessions/session-pending', () => ({ lifeSessions: {}, lifeStore: {} }))
vi.mock('@main/core/sessions/session-life-host', () => ({ sessionLifeSources: {} }))
vi.mock('@main/core/sessions/session-pending-history', () => ({ nativePendingInputLookup: vi.fn() }))
vi.mock('@main/core/acp/session-life-acp', () => ({ createAcpLegAdapter: vi.fn() }))
vi.mock('@main/core/sessions/session-life-pty', () => ({ createPtyLegAdapter: vi.fn() }))
vi.mock('@main/core/sessions/session-life-forks', () => ({ forkStore: {}, runtimeFork: vi.fn(), runtimeForks: vi.fn(), runtimeForksOf: vi.fn(), sessionLeg: vi.fn() }))
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({ sessionOwnedBy: vi.fn() }))
vi.mock('@shared/core/sessions/sessionEvents', () => ({ sessionLifeViewChannel: 'life' }))
vi.mock('@main/core/resource-monitor/resource-sampler', () => ({ reconcileResourceSampler: mocks.sampler }))
vi.mock('@main/core/dependencies/dependency-managers', () => ({ cleanupOldManagedAgentVersionsAtLaunch: mocks.cleanup, ensureAgentDependenciesProbed: mocks.probe, localDependencyManager: {}, offeredAgentsInventoried: mocks.inventoried.promise }))
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), error: vi.fn() } }))
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }))

const { startSessionHostReconciliation } = await import('./boot-lifecycle')

describe('session host boot', () => {
  it('cleans up old managed agent versions once at launch, after the first look at the agents', async () => {
    startSessionHostReconciliation()
    expect(mocks.probe).toHaveBeenCalledTimes(1)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(mocks.cleanup).not.toHaveBeenCalled()
    mocks.inventoried.resolve()
    await vi.waitFor(() => expect(mocks.cleanup).toHaveBeenCalledTimes(1))
  })
})
