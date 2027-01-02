import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionArchivalState } from '@gugu/core/shared/sessionArchival'
import type { AgentSessionArchivalOperation } from '@gugu/core/cloud/sessionArchival'

vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  OWNER_CACHE_KEY: 'owner', SESSION_CACHE_KEY: 'session',
  cacheString: (cache: Record<string, unknown> | null | undefined, key: string) => typeof cache?.[key] === 'string' ? cache[key] as string : '',
}))
import { projectArchivalOntoRoster, SessionpageAgentArchivalSync, type SessionpageArchivalSyncDeps } from '../../../../apps/desktop/electron/sessionpage/sessionpage-agent-archival'
import { agentsFile, listAgents } from '@gugu/core'
import { dirname } from 'node:path'
import { SessionpageLocalDeliveryRouter } from '../../../../apps/desktop/electron/sessionpage/session-injection'

let home: string
let local: SessionArchivalState
let remoteRevision: number
let sent: AgentSessionArchivalOperation[]
let deps: SessionpageArchivalSyncDeps
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gugu-archival-sync-'))
  local = { sessionId: 's', archivedAt: '2026-10-28T09:00:00Z', revision: 1,
    intervals: [{ id: 'interval', archivedAt: '2026-10-28T09:00:00Z', restoredAt: null }] }
  remoteRevision = 0; sent = []
  deps = { env: { GUGU_HOME: home }, getAuth: async () => ({ userId: 'owner', accessToken: 'fixture' }),
    resolveDeviceId: async () => 'device', inventory: async () => ({ archival: [local] }), subscribe: () => () => {},
    bindings: async () => [{ ownerUserId: 'owner', agentUserId: 'agent', sessionId: 's' }],
    adoptCloud: vi.fn(async () => {}), readIntervals: vi.fn(async () => []),
    readRevision: vi.fn(async () => remoteRevision), synchronize: vi.fn(async (_id, _device, _token, operation) => {
      sent.push(structuredClone(operation)); remoteRevision = operation.revision
    }) }
})
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

const stored = async () => JSON.parse(await readFile(join(home, 'taskpage-agent-archival-sync.json'), 'utf8'))
const restore = () => { local = { ...local, revision: 2, archivedAt: null,
  intervals: local.intervals.map((interval) => ({ ...interval, restoredAt: '2026-10-28T09:01:00Z' })) } }

it('retries a durable detach before taking the inventory snapshot, only when signed in', async () => {
  const order: string[] = []
  const sync = new SessionpageAgentArchivalSync({
    ...deps,
    retryDetachedArchives: async () => { order.push('detach') },
    inventory: async () => { order.push('snapshot'); return { archival: [local] } },
  })
  await sync.flush()
  // The first pass reads the journal twice: once to adopt, outside the outbox lock, and once to push.
  expect(order).toEqual(['detach', 'snapshot', 'snapshot'])
  await new SessionpageAgentArchivalSync({
    ...deps, getAuth: async () => null, retryDetachedArchives: async () => { order.push('signed-out') },
  }).flush()
  expect(order).not.toContain('signed-out')
})

describe('roster projection of session archival', () => {
  const row = (id: string, cache: Record<string, unknown>, status = 'idle') => ({ name: id, agent_type: 'claude-code', path: home, gugu_user_id: id, prompt: '', status, cache })
  const statuses = async () => Object.fromEntries((await listAgents({ GUGU_HOME: home })).map((agent) => [agent.gugu_user_id, agent.status]))
  it('archives the archived session\'s row, restores it on restore, and leaves rows archived for other reasons', async () => {
    const env = { GUGU_HOME: home }
    await mkdir(dirname(agentsFile(env)), { recursive: true })
    await writeFile(agentsFile(env), JSON.stringify({ agents: [
      row('archived-task', { session: 's', owner: 'owner' }),
      row('live-task', { session: 'other', owner: 'owner' }),
      row('ownerless', { session: 'never' }, 'archived'),
      row('ownerless-restored', { session: 'r' }, 'archived'),
    ] }))
    const never = { sessionId: 'never', archivedAt: null, revision: 0, intervals: [] }
    const restoredOwnerless = { sessionId: 'r', archivedAt: null, revision: 2, intervals: [] }
    await projectArchivalOntoRoster([local, never, restoredOwnerless], env)
    expect(await statuses()).toEqual({ 'archived-task': 'archived', 'live-task': 'idle', ownerless: 'archived', 'ownerless-restored': 'archived' })
    restore()
    await projectArchivalOntoRoster([local, never, restoredOwnerless], env)
    expect(await statuses()).toEqual({ 'archived-task': 'idle', 'live-task': 'idle', ownerless: 'archived', 'ownerless-restored': 'archived' })
  })
})

describe('archival done elsewhere, adopted by the host', () => {
  const cloudRow = (id: string, restoredAt: string | null = null) => ({ id, agentUserId: 'agent', archivedAt: '2026-10-28T10:00:00Z', restoredAt })
  const live = () => { local = { sessionId: 's', archivedAt: null, revision: 0, intervals: [] } }

  it('archives a session whose agent the cloud holds archived, before pushing, and does not send it back', async () => {
    live()
    deps.readIntervals = vi.fn(async () => [cloudRow('elsewhere')])
    deps.adoptCloud = vi.fn(async (_sessionId, interval) => {
      expect(sent).toEqual([])
      local = { sessionId: 's', archivedAt: interval.archivedAt, revision: 1, intervals: [interval] }
    })
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(deps.adoptCloud).toHaveBeenCalledWith('s', { id: 'elsewhere', archivedAt: '2026-10-28T10:00:00Z', restoredAt: null })
    expect(sent).toEqual([])
    expect((await stored()).agents.agent).toMatchObject({ archivedAt: '2026-10-28T10:00:00Z', intervals: { elsewhere: null } })
  })

  it('restores a session the cloud restored, and reads again only on news', async () => {
    deps.readIntervals = vi.fn(async () => [cloudRow('interval', '2026-10-28T11:00:00Z')])
    deps.adoptCloud = vi.fn(async () => { local = { ...local, revision: 2, archivedAt: null,
      intervals: [{ ...local.intervals[0], restoredAt: '2026-10-28T11:00:00Z' }] } })
    const sync = new SessionpageAgentArchivalSync(deps)
    await sync.flush()
    await sync.flush()
    expect(deps.adoptCloud).toHaveBeenCalledTimes(1)
    expect(deps.readIntervals).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
    await sync.adopt()
    expect(deps.readIntervals).toHaveBeenCalledTimes(2)
  })

  it('leaves what only this journal knows to be pushed', async () => {
    restore()
    deps.readIntervals = vi.fn(async () => [cloudRow('interval')])
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(deps.adoptCloud).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })

  it('asks again after a failed adoption', async () => {
    live()
    deps.readIntervals = vi.fn(async () => [cloudRow('elsewhere')])
    deps.adoptCloud = vi.fn(async () => { throw new Error('session busy') })
    const sync = new SessionpageAgentArchivalSync(deps)
    await expect(sync.flush()).rejects.toThrow('read again')
    await expect(sync.flush()).rejects.toThrow('read again')
    expect(deps.adoptCloud).toHaveBeenCalledTimes(2)
  })

  // Adopting waits for the session's lock, and a restore holding that lock waits for the outbox.
  it('does not hold the outbox while adopting, and keeps a restore pushed meanwhile', async () => {
    live()
    deps.readIntervals = vi.fn(async () => [cloudRow('elsewhere')])
    deps.adoptCloud = vi.fn(async (_sessionId, { id, archivedAt }) => {
      const restoredAt = '2026-10-28T10:01:00Z'
      const next = { sessionId: 's', archivedAt: null, revision: 2, intervals: [{ id, archivedAt, restoredAt }] }
      await sync.restoreRetained(next, async () => { local = next })
    })
    const sync: SessionpageAgentArchivalSync = new SessionpageAgentArchivalSync(deps)
    await sync.flush()
    expect((await stored()).agents.agent).toMatchObject({ archivedAt: null, intervals: { elsewhere: '2026-10-28T10:01:00Z' } })
    expect(sent).toHaveLength(1)
  })
})

describe('durable background session archival synchronization', () => {
  const limit = '团队智能体已到上限（137/137）。请管理员归档不用的智能体。'

  it('checks the live restore before publishing it and drops a refused operation, even after restart', async () => {
    const sync = new SessionpageAgentArchivalSync(deps)
    await sync.flush(local)
    const archived = local
    restore()
    const proposed = local
    local = archived
    const commit = vi.fn(async () => { local = proposed })
    vi.mocked(deps.synchronize!).mockRejectedValueOnce(Object.assign(new Error(limit), { code: 'P0001' }))
    await expect(sync.restoreRetained(proposed, commit)).rejects.toThrow(limit)
    expect(commit).not.toHaveBeenCalled()
    expect(vi.mocked(deps.synchronize!).mock.lastCall?.[4]).toEqual({ id: 'interval', edge: 'restored_at' })
    expect((await stored()).agents.agent.pending).toBeUndefined()
    const restarted = new SessionpageAgentArchivalSync(deps)
    await restarted.flush()
    expect(deps.synchronize).toHaveBeenCalledTimes(2)
    await restarted.restoreRetained(proposed, commit)
    await restarted.flush(local)
    expect(commit).toHaveBeenCalledOnce()
    expect(deps.synchronize).toHaveBeenCalledTimes(3)
    expect(restarted.confirmedRevision('agent', local)).toBe(proposed.revision)
  })

  it('keeps offline use, replays the uncertain write, and returns only that refusal to the host', async () => {
    const sync = new SessionpageAgentArchivalSync(deps)
    await sync.flush()
    restore()
    const proposed = local
    const commit = vi.fn(async () => {})
    vi.mocked(deps.synchronize!).mockRejectedValueOnce(new Error('network unavailable'))
    await sync.restoreRetained(proposed, commit)
    expect(commit).toHaveBeenCalledOnce()
    const pending = (await stored()).agents.agent.pending
    vi.mocked(deps.synchronize!).mockRejectedValueOnce(new Error(limit))
    deps.rejectOfflineRestore = vi.fn(async () => {
      const archivedAt = '2026-10-28T09:02:00Z'
      local = { ...proposed, archivedAt, revision: 3, intervals: [...proposed.intervals, { id: 'rollback', archivedAt, restoredAt: null }] }
    })
    const restarted = new SessionpageAgentArchivalSync(deps)
    await restarted.flush()
    expect(vi.mocked(deps.synchronize!).mock.lastCall?.[3]).toEqual(pending)
    await restarted.flush()
    expect(deps.rejectOfflineRestore).toHaveBeenCalledExactlyOnceWith(proposed, limit)
    expect(sent.at(-1)?.archivedAt).toBe(local.archivedAt)
    expect((await stored()).agents.agent.pending).toBeUndefined()
  })

  it('does not attribute an older queued rejection to a later restore', async () => {
    restore()
    vi.mocked(deps.synchronize!).mockRejectedValueOnce(new Error('timeout'))
    await expect(new SessionpageAgentArchivalSync(deps).flush()).rejects.toThrow('pending')
    local = { ...local, revision: 4, intervals: [...local.intervals, {
      id: 'later', archivedAt: '2026-10-28T09:02:00Z', restoredAt: '2026-10-28T09:03:00Z',
    }] }
    vi.mocked(deps.synchronize!).mockRejectedValueOnce(new Error(limit))
    deps.rejectOfflineRestore = vi.fn()
    const sync = new SessionpageAgentArchivalSync(deps)
    await sync.flush()
    expect(deps.rejectOfflineRestore).not.toHaveBeenCalled()
    expect(sync.confirmedRevision('agent', local)).toBe(4)
  })

  it('refuses direct delivery and every automatic wake while archived', async () => {
    const wake = vi.fn(async () => {})
    const router = new SessionpageLocalDeliveryRouter([], { archivalState: () => local, wakeSession: wake })
    await expect(router.tryInjectOrWake('s', { id: 'message', text: 'Do not execute' })).rejects.toMatchObject({ code: 'SESSION_ARCHIVED' })
    await expect(router.wakeSession('s')).rejects.toMatchObject({ code: 'SESSION_ARCHIVED' })
    expect(wake).not.toHaveBeenCalled()
    expect(local.archivedAt).not.toBeNull()
  })
  it('persists the exact operation before sending and retries it after restart', async () => {
    const uncertain: AgentSessionArchivalOperation[] = []
    deps.synchronize = vi.fn(async (_id, _device, _token, operation) => {
      expect((await stored()).agents.agent.pending).toEqual(operation)
      uncertain.push(structuredClone(operation)); throw new Error('network unavailable')
    })
    await expect(new SessionpageAgentArchivalSync(deps).flush(local)).rejects.toThrow('pending')
    expect(vi.mocked(deps.synchronize!).mock.lastCall?.[4]).toEqual({ id: 'interval', edge: 'archived_at' })
    const pending = (await stored()).agents.agent.pending
    deps.synchronize = vi.fn(async (_id, _device, _token, operation) => { sent.push(operation); remoteRevision = operation.revision })
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(vi.mocked(deps.synchronize!).mock.lastCall?.[4]).toBeUndefined()
    expect(sent).toEqual([pending]); expect(uncertain).toEqual([pending])
    expect((await stored()).agents.agent.pending).toBeUndefined()
    expect(deps.readRevision).toHaveBeenCalledTimes(1)
  })

  it('keeps a closed offline interval when archive has never reached the server', async () => {
    restore()
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ archivedAt: null, intervals: [{ archivedAt: '2026-10-28T09:00:00Z', restoredAt: '2026-10-28T09:01:00Z' }] })
  })

  it('does not let an in-flight archive overwrite the later restore', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let began!: () => void
    const started = new Promise<void>((resolve) => { began = resolve })
    deps.synchronize = vi.fn(async (_id, _device, _token, operation) => {
      sent.push(structuredClone(operation)); if (sent.length === 1) { began(); await gate }
      remoteRevision = operation.revision
    })
    const sync = new SessionpageAgentArchivalSync(deps)
    const first = sync.flush(); await started
    restore(); const second = sync.flush(); release()
    await Promise.all([first, second])
    expect(sent.map((operation) => operation.archivedAt)).toEqual(['2026-10-28T09:00:00Z', null])
    expect(sent[1].revision).toBeGreaterThan(sent[0].revision)
    expect(sent[1].intervals[0].id).toBe(sent[0].intervals[0].id)
    expect((await stored()).agents.agent.archivedAt).toBeNull()
  })

  it.each([true, false])('marks only a live restore in the existing interval payload (%s)', async live => {
    await new SessionpageAgentArchivalSync(deps).flush()
    restore()
    const sync = new SessionpageAgentArchivalSync(deps)
    await sync.flush(live ? local : undefined)
    expect(vi.mocked(deps.synchronize!).mock.lastCall?.[4]).toEqual(live ? { id: 'interval', edge: 'restored_at' } : undefined)
    expect(sync.confirmedRevision('agent', local)).toBe(2)
  })

  it('uploads long offline histories in bounded batches without losing intervals', async () => {
    restore()
    local.intervals = Array.from({ length: 600 }, (_, i) => ({ ...local.intervals[0], id: `interval-${i}` }))
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(sent.map((operation) => operation.intervals.length)).toEqual([256, 256, 88])
    expect(new Set(sent.flatMap((operation) => operation.intervals.map((interval) => interval.id))).size).toBe(600)
    const again = new SessionpageAgentArchivalSync(deps); await again.flush(); expect(sent).toHaveLength(3)
  })

  it('rebases a stale operation without changing or dropping its archive interval', async () => {
    deps.synchronize = vi.fn(async () => { restore(); remoteRevision = 20; throw Object.assign(new Error('stale'), { code: 'PT409' }) })
    await expect(new SessionpageAgentArchivalSync(deps).flush()).rejects.toThrow('pending')
    const pending = (await stored()).agents.agent.pending
    expect(pending.revision).toBe(21)
    expect(pending.archivedAt).toBeNull()
    expect(pending.intervals).toEqual(local.intervals)
    deps.synchronize = vi.fn(async (_id, _device, _token, operation) => { sent.push(operation) })
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(sent).toEqual([pending])
  })

  it('does not change parked identities belonging to another account or mint a new identity', async () => {
    deps.bindings = async () => [{ ownerUserId: 'other', agentUserId: 'parked', sessionId: 's' }]
    await new SessionpageAgentArchivalSync(deps).flush()
    expect(deps.synchronize).not.toHaveBeenCalled(); expect(deps.readRevision).not.toHaveBeenCalled()
  })
})
