// One provision per session. A creation that binds the identity before its session starts (in a chat, a spawn) hands
// that binding to the start, which provisioned it a second time. Asking for a session's address (a published message, the inbox, an attachment) used to run
// the whole provisioning entry again: at a new agent's start it overlapped the start's own provision while the cloud
// mint that start began was in flight, and at every turn end it provisioned the bound session again (roster write,
// delivery owner, "provisioned" event, inbox pull). A start that read the row as minting just before the mint landed
// then ran a second mint of the same identity.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

const cloud = vi.hoisted(() => ({
  trips: [] as Array<PromiseWithResolvers<{ agentId: string; displayName: string; chatStatus: string | null }>>,
  /** Held once: the next roster read waits for it after reading. */
  holdNextRead: null as null | (() => Promise<void>),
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
    prepareSessionpageDeliveryOwner: (...args: Parameters<typeof registry.prepareSessionpageDeliveryOwner>) => {
      cloud.prepared += 1
      return registry.prepareSessionpageDeliveryOwner(...args)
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
const { unregisterSessionpageDeliveryOwners } = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-delivery-owner-registry')

const OWNER = 'owner-one-provision'
const auth = { accessToken: 'token', refreshToken: 'refresh', userId: OWNER }
const facts = (sessionId: string) => ({ sessionId, providerId: 'codex', surface: 'acp' as const, cwd: '/work', projectId: 'project', displayName: 'Codex 1' })
const host = (env: NodeJS.ProcessEnv) => createSessionpageIdentityHost({
  env, getAuth: async () => auth, resolveDeviceId: async () => 'device-1', privateFolderOf: async () => null,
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
  it('an address asked during a new agent\'s start takes that start\'s provision', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-start-')
    const identity = host(env)
    const start = identity.provisionSessionStart({ ...facts('session-new'), lifecycle: 'fresh' })
    const address = identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-new' })
    const started = await start
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: started!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await expect(address).resolves.toEqual({ chatId: 'dm-1', agentUserId: started!.guguAgentUserId })
    expect(cloud.prepared, 'the delivery owner was prepared by one provision').toBe(1)
    expect(cloud.trips, 'one mint').toHaveLength(1)
    expect(await listAgents(env, { includeGuests: true })).toHaveLength(1)
  })

  it('an address asked cold, before the start, binds once and hands that binding to the start', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-cold-')
    const identity = host(env)
    // The address reads the roster first; the start is asked while that read is held.
    let start: Promise<unknown> | null = null
    cloud.holdNextRead = async () => { start = identity.provisionSessionStart({ ...facts('session-cold'), lifecycle: 'fresh' }) }
    const address = identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-cold' })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    const agentId = (await listAgents(env, { includeGuests: true }))[0]!.gugu_user_id
    cloud.trips[0]!.resolve({ agentId, displayName: 'Codex 1', chatStatus: null })
    await expect(address).resolves.toEqual({ chatId: 'dm-1', agentUserId: agentId })
    await expect(start).resolves.toMatchObject({ guguAgentUserId: agentId })
    expect(cloud.prepared, 'the delivery owner was prepared once, by the one provision').toBe(1)
    expect(cloud.trips, 'one mint').toHaveLength(1)
    // The session's next address is read: a live owner is never prepared again by it.
    await identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-cold' })
    expect(cloud.prepared).toBe(1)
  })

  it.each([true, false])('an agent bound at its creation is provisioned once from creation to start (in a chat: %s)', async (inChat) => {
    const env = await isolatedGuguEnv('gugu-one-provision-created-')
    const sessionId = `session-created-${inChat}`
    const identity = host(env)
    const created = await identity.provisionSessionStart({
      ...facts(sessionId), lifecycle: 'fresh', creation: true, ...(inChat ? { birthGroup: { chatId: 'group-1', asTask: true } } : {}),
    })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: inChat ? 'joined' : null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    // The session's start, after the creation wrote its row.
    const started = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.prepared, 'the creation\'s provision is the start\'s').toBe(1)
    expect(cloud.trips, 'one mint, so one admission into the chat').toHaveLength(1)
    // The seat the start hands its agent is the row's now: the mint landed and the chat admitted it.
    if (inChat) expect(started?.chatContext).toMatchObject({ chatId: 'group-1', membership: 'member' })
    // A later start provisions as every start does.
    await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'resume' })
    expect(cloud.prepared).toBe(2)
  })

  it('a start without its creation\'s handoff (a new process) reuses the row its creation bound: one identity', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-handoff-lost-')
    const created = await host(env).provisionSessionStart({ ...facts('session-lost'), lifecycle: 'fresh', creation: true })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    // The handoff lives in the process that made it; the next process has only the row.
    vi.resetModules()
    const fresh = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-identity-host')
    const identity = fresh.createSessionpageIdentityHost({
      env, getAuth: async () => auth, resolveDeviceId: async () => 'device-1', privateFolderOf: async () => null,
      sessionFacts: async ({ sessionId }) => facts(sessionId), listSessionFacts: async () => [],
    })
    const started = await identity.provisionSessionStart({ ...facts('session-lost'), lifecycle: 'resume' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.trips, 'no second mint').toHaveLength(1)
    expect(await listAgents(env, { includeGuests: true }), 'one identity').toHaveLength(1)
  })

  it.each(['another account', 'the release boundary'] as const)('a handoff whose delivery owner was released (by %s) is not taken: the start prepares the owner again', async (release) => {
    const env = await isolatedGuguEnv('gugu-one-provision-handoff-released-')
    const identity = host(env)
    const sessionId = `session-released-${release.length}`
    const created = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh', creation: true })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    // This owner's delivery claims were released before the session starts, the roster row kept.
    if (release === 'another account') expect(await unregisterForeignSessionpageAgents(env, 'another-owner')).toBe(1)
    else await unregisterSessionpageDeliveryOwners(created!.guguAgentUserId)
    const started = await identity.provisionSessionStart({ ...facts(sessionId), lifecycle: 'fresh' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.prepared, 'the released delivery owner is prepared again').toBe(2)
    expect(cloud.trips, 'no second mint').toHaveLength(1)
  })

  it('a start that takes a handoff hands on what the row holds now (the direct chat its address opened)', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-handoff-fresh-')
    const identity = host(env)
    // Asked before the session starts: the address binds it, and opens the owner's direct chat once the mint lands.
    const address = identity.ensureAgentAddress({ projectId: 'project', sessionId: 'session-fresh-row' })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    const agentId = (await listAgents(env, { includeGuests: true }))[0]!.gugu_user_id
    cloud.trips[0]!.resolve({ agentId, displayName: 'Codex 1', chatStatus: null })
    await expect(address).resolves.toEqual({ chatId: 'dm-1', agentUserId: agentId })
    const started = await identity.provisionSessionStart({ ...facts('session-fresh-row'), lifecycle: 'fresh' })
    expect(cloud.prepared, 'the handoff was taken').toBe(1)
    expect(started).toMatchObject({ guguAgentUserId: agentId, chatId: 'dm-1', event: { chatId: 'dm-1' } })
  })

  it('a native start does not take an ACP creation\'s handoff: the ACP compatibility owner does not hold its claim', async () => {
    const env = await isolatedGuguEnv('gugu-one-provision-handoff-leg-')
    const identity = host(env)
    const created = await identity.provisionSessionStart({ ...facts('session-leg'), lifecycle: 'fresh', creation: true })
    await vi.waitFor(() => expect(cloud.trips).toHaveLength(1))
    cloud.trips[0]!.resolve({ agentId: created!.guguAgentUserId, displayName: 'Codex 1', chatStatus: null })
    await vi.waitFor(async () => expect((await rowOf(env, created!.guguAgentUserId))?.cache?.sessionpage_cloud_identity_state).toBe('ready'))
    // The session's terminal leg starts before its ACP start took the handoff.
    const started = await identity.provisionSessionStart({ ...facts('session-leg'), surface: 'tui', lifecycle: 'fresh' })
    expect(started?.guguAgentUserId).toBe(created!.guguAgentUserId)
    expect(cloud.prepared, 'the native leg prepares its own owner').toBe(2)
    expect(localSessionDeliveryTarget.boundSessionIdByAgent(created!.guguAgentUserId), 'its offline blocker is in place').toBe('session-leg')
    expect(cloud.trips, 'no second mint').toHaveLength(1)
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
