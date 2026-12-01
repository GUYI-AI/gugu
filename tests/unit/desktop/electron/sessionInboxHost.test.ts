import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { kickInboxWhenAuthed } from '../../../../apps/desktop/electron/sessionpage/agent-inbox-kick'

function loadInboxWiring() {
  const getAuth = vi.fn<() => Promise<{ accessToken: string; userId: string } | null>>()
    .mockResolvedValue({ accessToken: 'first', userId: 'owner' })
  const record = vi.fn()
  const drainSessionMessageOutboxById = vi.fn(async (_id: string) => {})
  const sessionLive = vi.fn()
  const kickAgentInboxPull = vi.fn()
  const fetchThreadMessagesViaRest = vi.fn()
  const globals = {
    authProvider: { getAuth },
    loadEmdashBridge: () => ({ sessionBootTasks: { record }, drainSessionMessageOutboxById }),
    getSessionpageLocalDelivery: () => ({ sessionLive }),
    kickInboxWhenAuthed,
    kickAgentInboxPull,
    agentInboxDepsFromBridge: (deps: unknown) => deps,
    createDeviceSessionpageBridge: () => ({}),
    resolveGuguIdsForInbox: vi.fn(),
    fetchThreadMessagesViaRest,
    createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
    process: { env: {} },
  }
  const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const inbox = main.indexOf('function kickInboxForAgent(')
  const inboxEnd = main.indexOf('const inheritedOwnerTimeZone', inbox)
  const live = main.indexOf('function onSessionpageSessionLive(')
  const liveEnd = main.indexOf('function runLocalSessionAction(', live)
  expect(inbox).toBeGreaterThanOrEqual(0)
  expect(inboxEnd).toBeGreaterThan(inbox)
  expect(live).toBeGreaterThan(inboxEnd)
  expect(liveEnd).toBeGreaterThan(live)
  const { outputText } = ts.transpileModule(main.slice(inbox, inboxEnd) + main.slice(live, liveEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const host = runInNewContext(`${outputText}\n({ kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive })`, globals) as {
    kickInboxForAgent: (agent: string, trigger: string, bootTaskId?: string) => void
    settleSessionLifeSources: (
      rows: { sources: { agentUserId: string; row: string }[] }[],
      settle: (agent: string, sources: { row: string }[], deps: { accessToken: string }) => Promise<void>,
    ) => Promise<void>
    onSessionpageSessionLive: (agent: string, session: string, trigger?: string) => void
  }
  return { host, getAuth, record, sessionLive, drainSessionMessageOutboxById, kickAgentInboxPull }
}

describe('session inbox host wiring', () => {
  it('records a failed boot read against its boot task and uses fresh credentials on the next kick', async () => {
    const f = loadInboxWiring()
    const blocked = new Error('auth unavailable')
    f.getAuth.mockRejectedValueOnce(blocked)
    f.host.kickInboxForAgent('agent', 'boot-scan', 'boot-task')
    await vi.waitFor(() => expect(f.record).toHaveBeenCalledExactlyOnceWith('inbox-wake', 'boot-task', blocked))
    expect(f.kickAgentInboxPull).not.toHaveBeenCalled()

    f.getAuth.mockResolvedValue({ accessToken: 'rotated', userId: 'owner' })
    f.host.kickInboxForAgent('agent', 'wake-complete')
    await vi.waitFor(() => expect(f.kickAgentInboxPull).toHaveBeenCalledExactlyOnceWith(
      'agent', expect.objectContaining({ accessToken: 'rotated', ownerUserId: 'owner' }), 'wake-complete',
    ))
  })

  it('ignores empty batches and settles interleaved messages by agent in first-seen order', async () => {
    const f = loadInboxWiring()
    const settle = vi.fn(async (_agent: string, _sources: { row: string }[], _deps: { accessToken: string }) => {})
    await f.host.settleSessionLifeSources([{ sources: [] }], settle)
    expect(f.getAuth).not.toHaveBeenCalled()
    await f.host.settleSessionLifeSources([
      { sources: [{ agentUserId: 'b', row: '1' }, { agentUserId: 'a', row: '2' }] },
      { sources: [{ agentUserId: 'b', row: '3' }] },
    ], settle)
    expect(settle.mock.calls).toEqual([
      ['b', [{ row: '1' }, { row: '3' }], expect.objectContaining({ accessToken: 'first' })],
      ['a', [{ row: '2' }], expect.objectContaining({ accessToken: 'first' })],
    ])
    f.getAuth.mockResolvedValue(null)
    await expect(f.host.settleSessionLifeSources([{ sources: [{ agentUserId: 'a', row: '4' }] }], settle))
      .rejects.toThrow('the inbox rows of a pending batch cannot be settled while signed out')
    expect(settle).toHaveBeenCalledTimes(2)
  })

  it('kicks inbox and drains outbox for each readiness trigger, announcing live only on readiness', async () => {
    const f = loadInboxWiring()
    f.host.onSessionpageSessionLive('agent', 'ready')
    f.host.onSessionpageSessionLive('agent', 'late', 'ready-overdue')
    expect(f.sessionLive).toHaveBeenCalledExactlyOnceWith('ready')
    expect(f.drainSessionMessageOutboxById.mock.calls).toEqual([['ready'], ['late']])
    await vi.waitFor(() => expect(f.kickAgentInboxPull.mock.calls.map(call => call[2]))
      .toEqual(['session-live', 'ready-overdue']))
  })
})
