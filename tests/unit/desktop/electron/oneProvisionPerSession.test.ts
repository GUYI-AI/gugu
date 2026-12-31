// One provision per session: its start. Every other caller (the terminal host, the chat-page envelope, the platform
// token, an address for the inbox, publication or attachments) reads the binding the start wrote and fails loudly
// when there is none. A start that reuses a binding (a creation in a chat bound it, or a resume) neither mints again
// while the mint it read is in flight nor prepares a delivery owner that is already in place.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProvisionRefusedError } from '@gugu/core/cloud/ownedAgent'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

const cloud = vi.hoisted(() => ({
  trips: [] as Array<PromiseWithResolvers<{ agentId: string; displayName: string; chatStatus: string | null }>>,
  /** Held once: the next roster read waits for it after reading. */
  holdNextRead: null as null | (() => Promise<void>),
  /** Preparations that changed the delivery owner. */
  prepared: 0,
}))
vi.mock('@main/lib/events', () => ({ events: { emit: () => {}, on: () => () => {} } }))
vi.mock('@gugu/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@gugu/core')>()
  return {
    ...core,
    provisionSessionpageAgentOneTrip: () => {
      const trip = Promise.withResolvers<{ agentId: string; displayName: string; chatStatus: string | null }>()
      cloud.trips.push(trip)
      return trip.promise
    },
    listAgents: async (...args: Parameters<typeof core.listAgents>) => {
      const snapshot = await core.listAgents(...args)
      const hold = cloud.holdNextRead
      if (hold) {
        cloud.holdNextRead = null
        await hold()
      }
      return snapshot
    },
  }
})
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-delivery-owner-registry', async (importOriginal) => {
  const registry = await importOriginal<typeof import('../../../../apps/desktop/electron/sessionpage/sessionpage-delivery-owner-registry')>()
  return {
    ...registry,
    prepareSessionpageDeliveryOwner: async (...args: Parameters<typeof registry.prepareSessionpageDeliveryOwner>) => {
      const changed = await registry.prepareSessionpageDeliveryOwner(...args)
      if (changed) cloud.prepared += 1
      return changed
    },
  }
})
vi.mock('../../../../apps/desktop/electron/supabase', () => {
  const empty = { data: [], error: null }
  const query = { select: () => query, eq: () => query, in: () => query, limit: async () => empty, then: (resolve: (value: typeof empty) => void) => resolve(empty) }
  return {
    makeChatClient: () => ({ rpc: async () => ({ data: 'dm-1', error: null }), from: () => query }),
    makeIdentityClient: () => ({ rpc: async () => ({ data: null, error: null }) }),
  }
})

const { listAgents } = await import('@gugu/core')
const { createSessionpageIdentityHost } = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-identity-host')
const { unregisterForeignSessionpageAgents } = await import('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning')
const { localSessionDeliveryTarget } = await import('../../../../apps/desktop/electron/sessionpage/local-session-delivery')
const { prepareSessionpageDeliveryOwner, unregisterSessionpageDeliveryOwners } = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-delivery-owner-registry')
const { emdashAgentRegistry, registerEmdashAgent } = await import('../../../../apps/desktop/electron/sessionpage/emdash-agent-registry')
const { registerOfflineLocalSessionDelivery } = await import('../../../../apps/desktop/electron/sessionpage/local-session-delivery')

const OWNER = 'owner-one-provision'
const auth = { accessToken: 'token', refreshToken: 'refresh', userId: OWNER }
const facts = (sessionId: string) => ({ sessionId, providerId: 'codex', surface: 'acp' as const, cwd: '/work', projectId: 'project', displayName: 'Codex 1' })
const noStart = async (sessionId: string) => { throw new Error(`unexpected start of ${sessionId}`) }
const host = (env: NodeJS.ProcessEnv, startToBind: (sessionId: string) => Promise<void> = noStart) => createSessionpageIdentityHost({
  env, getAuth: async () => auth, resolveDeviceId: async () => 'device-1', privateFolderOf: async () => null, startToBind,
  sessionFacts: async ({ sessionId }) => facts(sessionId), listSessionFacts: async () => [],
})
const rowOf = async (env: NodeJS.ProcessEnv, agentId: string) =>
  (await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === agentId)

beforeEach(() => {
  cloud.trips = []
  cloud.holdNextRead = null
  cloud.prepared = 0
})

describe('one provision per session', () => {
  const limit = '智能体已到上限（137/137）。归档不用的就能再建。'

  it.each(['acp', 'tui'] as const)('a denied new identity prevents %s startup and does not remove another agent', async surface => {
    const env = await isolatedGuguEnv('gugu-denied-mint-')
    await createTestLocalAgent(env, { gugu_user_id: 'existing', name: 'Other' }, {
      cache: { emdash_session_id: 'existing-session', sessionpage_owner_user_id: OWNER },
    })
    const identity = host(env)
    const pending = await identity.provisionSessionStart({ ...facts(`denied-${surface}`), surface, lifecycle: 'fresh' })
    const start = pending!.confirmStart!()
    const denial = expect(start).rejects.toMatchObject({ message: limit, awaitsPerson: true })
    cloud.trips[0]!.reject(new ProvisionRefusedError(400, 'P0001', limit))
    await denial
    expect(cloud.trips).toHaveLength(1)
    expect(await rowOf(env, pending!.guguAgentUserId)).toBeUndefined()
    expect(await rowOf(env, 'existing')).toBeDefined()
  })

  it('an unrelated refusal keeps the local start policy outside a chat', async () => {
    const env = await isolatedGuguEnv('gugu-local-mint-')
    const pending = await host(env).provisionSessionStart({ ...facts('unrelated-refusal'), lifecycle: 'fresh' })
    cloud.trips[0]!.reject(new ProvisionRefusedError(400, 'P0001', 'device unavailable'))
    await expect(pending!.confirmStart!()).resolves.toBeUndefined()
  })

  it('a replacement refused while restoring fails the restore and leaves it available to retry', async () => {
    const env = await isolatedGuguEnv('gugu-replacement-mint-')
    const identity = host(env)
    identity.provisionDeps.birthGroupOf = async () => ({ chatId: 'old-group', asTask: true })
    const restore = () => identity.restore({ projectId: 'project', sessionId: 'removed' }, { userId: 'gone', removedAt: '2026-10-28T09:00:00Z' })
    const first = expect(restore()).rejects.toThrow(limit)
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.reject(new ProvisionRefusedError(400, 'P0001', limit))
    await first
    expect(await listAgents(env, { includeGuests: true })).toHaveLength(0)
    const second = restore()
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(2))
    const [replacement] = await listAgents(env, { includeGuests: true })
    cloud.trips[1]!.resolve({ agentId: replacement!.gugu_user_id, displayName: 'Codex 1', chatStatus: null })
    await second
    await vi.waitFor(async () => expect((await rowOf(env, replacement!.gugu_user_id))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
  })

  it('an address asked before any start bound the session starts it and reads that start\'s binding (an import\'s first files)', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-cold-')
    const starts: string[] = []
    const identity = host(env, async (sessionId) => {
      starts.push(sessionId)
      await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh' })
    })
    const address = identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-cold' })
    await vi.waitFor(() => expect(cloud.trips, 'one mint, by the start').toHaveLength(1))
    const [row] = await listAgents(env, { includeGuests: true })
    cloud.trips[0]!.resolve({ agentId: row!.gugu_user_id!, displayName: 'Codex 1', chatStatus: null })
    await expect(address).resolves.toEqual({ chatId: 'dm-1', agentUserId: row!.gugu_user_id })
    expect(starts, 'started once, by its address').toEqual(['session-cold'])
    expect(cloud.prepared).toBe(1)
    expect(cloud.trips, 'one mint').toHaveLength(1)
  })

  it('a start with no name to mint under (its identity is in another Gugu home) mints nothing and is not retried', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-elsewhere-')
    const { displayName: _none, ...nameless } = facts('session-elsewhere')
    await expect(host(env).provisionSessionStart({ ...nameless, lifecycle: 'resume' }))
      .rejects.toMatchObject({ message: expect.stringMatching(/^session_outside_home:/), awaitsPerson: true })
    expect(cloud.trips, 'no mint').toHaveLength(0)
    expect(await listAgents(env, { includeGuests: true }), 'no row').toHaveLength(0)
  })

  it('an address whose start binds no identity fails with that start\'s reason and mints nothing', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-cold-fail-')
    const identity = host(env, async () => { throw new Error('Session session-cold: its start is still binding its identity after 15 s') })
    await expect(identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-cold' })).rejects.toThrow('after 15 s')
    expect(cloud.trips, 'no mint').toHaveLength(0)
    expect(await listAgents(env, { includeGuests: true }), 'no row').toHaveLength(0)
  })

  it('an address whose account changed while its start bound fails rather than reading another account\'s binding', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-cold-account-')
    const identity = host(env, async () => { auth.userId = 'another-owner' })
    try {
      await expect(identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-cold' })).rejects.toThrow('the account changed')
    } finally { auth.userId = OWNER }
    expect(cloud.trips, 'no mint').toHaveLength(0)
  })

  it('an address asked while a new agent\'s mint is in flight reads its start\'s binding', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-start-')
    const identity = host(env)
    const started = await identity.provisionSessionStart({ ...facts('session-new'), lifecycle: 'fresh' })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    const address = identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-new' })
    cloud.trips[0]!.resolve({ agentId: started!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await expect(address).resolves.toEqual({ chatId: 'dm-1', agentUserId: started!.guguAgentUserId })
    expect(cloud.prepared, 'the delivery owner was prepared by the start alone').toBe(1)
    expect(cloud.trips, 'one mint').toHaveLength(1)
    expect(await listAgents(env, { includeGuests: true })).toHaveLength(1)
  })

  it.each([true, false])('an agent bound at its creation is minted and prepared once from creation to start (in a chat: %s)', async (inChat) => {
    const env = await isolatedGuguEnv('gugu-one-provision-created-')
    const sessionId = `session-created-${inChat}`
    const identity = host(env)
    const birth = inChat ? { birthGroup: { chatId: 'group-1', asTask: true } } : {}
    const created = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh', ...birth })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    // The session's start reuses the row while the creation's mint is still in flight, then the mint lands.
    const started = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh', ...birth })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: inChat ? 'joined' : null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    expect(cloud.prepared, 'the start found the creation\'s delivery owner in place').toBe(1)
    expect(cloud.trips, 'one mint, so one admission into the chat').toHaveLength(1)
  })

  it.each(['another account', 'the release boundary'] as const)('a delivery owner released (by %s) before the start is prepared again by it', async (release) => {
    const env = await isolatedGuguEnv('gugu-one-provision-released-')
    const identity = host(env)
    const sessionId = `session-released-${release.length}`
    const created = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh' })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    if (release === 'another account') expect(await unregisterForeignSessionpageAgents(env, 'another-owner')).toBe(1)
    else await unregisterSessionpageDeliveryOwners(created!.guguAgentUserId)
    const started = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'resume' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.prepared, 'the released delivery owner is prepared again').toBe(2)
    expect(cloud.trips, 'no second mint').toHaveLength(1)
  })

  it('a terminal start after an ACP one prepares its own native owner', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-leg-')
    const identity = host(env)
    const created = await identity.provisionSessionStart({ ...facts('session-leg'), lifecycle: 'fresh' })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    const started = await identity.provisionSessionStart({ ...facts('session-leg'), surface: 'tui', lifecycle: 'resume' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.prepared, 'the native leg prepares its own owner').toBe(2)
    expect(localSessionDeliveryTarget.boundSessionIdByAgent(created!.guguAgentUserId), 'its offline blocker is in place').toBe('session-leg')
    expect(cloud.trips, 'no second mint').toHaveLength(1)
  })

  it.each(['emdash', 'native'] as const)('a claim held by two owners at once is prepared again, not taken as prepared (%s)', async (kind) => {
    const claim = { guguAgentUserId: `agent-dual-${kind}`, sessionId: `session-dual-${kind}` }
    registerEmdashAgent(claim)
    registerOfflineLocalSessionDelivery(claim.guguAgentUserId, { sessionId: claim.sessionId, providerId: 'codex' })
    await expect(prepareSessionpageDeliveryOwner(kind, claim, { providerId: 'codex' })).resolves.toBe(true)
    // One owner is left: the ACP compatibility owner for `emdash`, the offline blocker for a native start.
    expect(emdashAgentRegistry.boundSessionIdByAgent(claim.guguAgentUserId)).toBe(kind === 'emdash' ? claim.sessionId : null)
    expect(localSessionDeliveryTarget.boundSessionIdByAgent(claim.guguAgentUserId)).toBe(kind === 'emdash' ? null : claim.sessionId)
    // That one alone: preparing again changes nothing.
    await expect(prepareSessionpageDeliveryOwner(kind, claim, { providerId: 'codex' })).resolves.toBe(false)
    await unregisterSessionpageDeliveryOwners(claim.guguAgentUserId)
  })

  it('an address of a bound session reads its binding and provisions nothing', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-bound-')
    await createTestLocalAgent(env, { gugu_user_id: 'agent-bound', name: 'Codex 1' }, {
      cache: { emdash_session_id: 'session-bound', sessionpage_owner_user_id: OWNER, sessionpage_direct_chat_id: 'dm-bound', sessionpage_cloud_identity_state: 'ready' },
    })
    const before = (await rowOf(env, 'agent-bound'))?.cache
    const identity = host(env)
    // The inbox and the publication ask at the same turn end.
    await expect(Promise.all([
      identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-bound' }),
      identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-bound' }),
    ])).resolves.toEqual([{ chatId: 'dm-bound', agentUserId: 'agent-bound' }, { chatId: 'dm-bound', agentUserId: 'agent-bound' }])
    expect(cloud.prepared).toBe(0)
    expect((await rowOf(env, 'agent-bound'))?.cache, 'the row was not written').toEqual(before)
  })

  it.each([false, true])('a start that read the row as minting before the mint landed does not mint again (born in a chat: %s)', async (born) => {
    const env = await isolatedGuguEnv('gugu-one-provision-mint-')
    const sessionId = `session-mint-${born}`
    const identity = host(env)
    const info = { ...facts(sessionId), lifecycle: 'fresh' as const, ...(born ? { birthGroup: { chatId: 'group-1', asTask: true } } : {}) }
    const first = await identity.provisionSessionStart(info)
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    expect((await rowOf(env, first!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('pending')
    // The next start reads the row while it is still minting; the mint lands before that start goes on.
    cloud.holdNextRead = async () => {
      cloud.trips[0]!.resolve({ agentId: first!.guguAgentUserId, displayName: 'Codex 1', chatStatus: born ? 'joined' : null })
      await vi.waitFor(async () => expect((await rowOf(env, first!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    }
    await identity.provisionSessionStart({ ...info, lifecycle: 'resume' })
    expect(cloud.holdNextRead, 'the second start read the row before the landing').toBeNull()
    expect(cloud.trips, 'one mint, so one admission into the chat').toHaveLength(1)
    expect((await rowOf(env, first!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready')
  })
})
