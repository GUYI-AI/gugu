import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Agent = { gugu_user_id: string | null; cache?: Record<string, string> }
const activeAgent: Agent = { gugu_user_id: 'agent', cache: { project: 'project', session: 'session' } }

function loadRosterWiring() {
  const bridge = {
    disposeSessionpageAgentSession: vi.fn(async () => {}),
    emdashSessionpageSessionFacts: vi.fn(async () => [{ sessionId: 'session', projectId: 'project' }]),
    archiveSession: vi.fn(async () => {}),
    removeSessionSchedules: vi.fn(async () => 2),
    emdashStopSession: vi.fn(async () => {}),
  }
  const primary = { revokeSubject: vi.fn(async () => {}) }
  const integration = { revokeSubject: vi.fn(async () => {}) }
  const extension = { revokeSubject: vi.fn(async () => {}) }
  const globals = {
    loadEmdashBridge: () => bridge,
    primaryGuguMcpHost: primary,
    integrationMcp: { currentHost: () => integration },
    extensionGatewayHost: extension,
    cacheString: (cache: Record<string, string> | undefined, key: string) => cache?.[key],
    SESSION_CACHE_KEY: 'session',
    PARKED_SESSION_CACHE_KEY: 'parked',
    PROJECT_CACHE_KEY: 'project',
    unregisterSessionpageDeliveryOwners: vi.fn(async () => {}),
    listAgents: vi.fn(async () => [activeAgent]),
    assistantRetireLogger: { info: vi.fn() },
    releaseAgentLocalFootprint: vi.fn(async () => {}),
    readSessionpageOpenTarget: vi.fn(async () => ({ sessionId: 'session', projectId: 'project' })),
    process: { env: {} },
  }
  const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const dispose = main.indexOf('async function disposeSessionpageAgentFromRoster(')
  const disposeEnd = main.indexOf('function focusMainWindow()', dispose)
  const retire = main.indexOf('async function retireSessionpageAgent(')
  const retireEnd = main.indexOf('registerSessionpageAgentIpcHandlers(', retire)
  expect(dispose).toBeGreaterThanOrEqual(0)
  expect(disposeEnd).toBeGreaterThan(dispose)
  expect(retireEnd).toBeGreaterThan(retire)
  const { outputText } = ts.transpileModule(main.slice(dispose, disposeEnd) + main.slice(retire, retireEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const host = runInNewContext(
    `${outputText}\n({ onLocalAgentRosterRemoved, retireSessionpageAgent, stopSessionpageAgent })`, globals,
  ) as {
    onLocalAgentRosterRemoved: (agent: Agent, reason: string, receipt?: { userId: string }) => Promise<void>
    retireSessionpageAgent: (agentId: string) => Promise<{ found: boolean; schedulesRemoved: number }>
    stopSessionpageAgent: (agentId: string) => Promise<void>
  }
  return { host, bridge, primary, integration, extension, ...globals }
}

describe('session agent roster wiring', () => {
  it('rejects a mismatched removal receipt before touching delivery or cards', async () => {
    const f = loadRosterWiring()
    await expect(f.host.onLocalAgentRosterRemoved(activeAgent, 'cloud-removed', { userId: 'other' }))
      .rejects.toThrow('Confirmed removal receipt does not match the Agent')
    expect(f.unregisterSessionpageDeliveryOwners).not.toHaveBeenCalled()
    expect(f.primary.revokeSubject).not.toHaveBeenCalled()
    expect(f.bridge.archiveSession).not.toHaveBeenCalled()
  })

  it('revokes all three cards and archives the parked task only on confirmed cloud removal', async () => {
    const f = loadRosterWiring()
    const parked = { ...activeAgent, cache: { project: 'project', parked: 'session' } }
    await f.host.onLocalAgentRosterRemoved(parked, 'cloud-gone')
    expect(f.bridge.archiveSession).not.toHaveBeenCalled()
    const receipt = { userId: 'agent' }
    await f.host.onLocalAgentRosterRemoved(parked, 'cloud-removed', receipt)
    for (const host of [f.primary, f.integration, f.extension]) {
      expect(host.revokeSubject.mock.calls).toEqual([['agent'], ['agent']])
    }
    expect(f.unregisterSessionpageDeliveryOwners).toHaveBeenCalledBefore(f.primary.revokeSubject)
    expect(f.bridge.archiveSession).toHaveBeenCalledExactlyOnceWith('project', 'session', { removeSocialIdentity: true }, receipt)
    expect(f.bridge.disposeSessionpageAgentSession).not.toHaveBeenCalled()
  })

  it('retires the old assistant in order and skips missing agents', async () => {
    const f = loadRosterWiring()
    await expect(f.host.retireSessionpageAgent('absent')).resolves.toEqual({ found: false, schedulesRemoved: 0 })
    expect(f.bridge.removeSessionSchedules).not.toHaveBeenCalled()
    await expect(f.host.retireSessionpageAgent('agent')).resolves.toEqual({ found: true, schedulesRemoved: 2 })
    expect(f.bridge.removeSessionSchedules).toHaveBeenCalledExactlyOnceWith('session')
    expect(f.bridge.removeSessionSchedules).toHaveBeenCalledBefore(f.unregisterSessionpageDeliveryOwners)
    expect(f.unregisterSessionpageDeliveryOwners).toHaveBeenCalledBefore(f.releaseAgentLocalFootprint)
    expect(f.releaseAgentLocalFootprint).toHaveBeenCalledExactlyOnceWith({ agentUserId: 'agent', identityRemoved: false, env: {} })
    expect(f.releaseAgentLocalFootprint).toHaveBeenCalledBefore(f.bridge.disposeSessionpageAgentSession)
    expect(f.bridge.disposeSessionpageAgentSession).toHaveBeenCalledBefore(f.primary.revokeSubject)
  })

  it('keeps owner-change disposal and explicit stop as separate operations', async () => {
    const f = loadRosterWiring()
    await f.host.onLocalAgentRosterRemoved(activeAgent, 'owner-change')
    expect(f.bridge.disposeSessionpageAgentSession).toHaveBeenCalledExactlyOnceWith({ projectId: 'project', sessionId: 'session' })
    expect(f.primary.revokeSubject).not.toHaveBeenCalled()
    await f.host.stopSessionpageAgent('agent')
    expect(f.bridge.emdashStopSession).toHaveBeenCalledExactlyOnceWith({ projectId: 'project', sessionId: 'session' })
  })
})
