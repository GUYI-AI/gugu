// A roster row left marked as minting ('pending') after its identity landed — its landing write was lost to a stale
// cache write — used to be skipped by every presence reconcile, so an archive that removed it in the cloud never
// reached this device. The reconcile asks about such rows too: any answer about the identity proves it landed.
import { describe, expect, test, vi } from 'vitest'
import {
  createDeviceRuntimeHostLoop,
  createLocalDeviceIdResolver,
  type DeviceHeartbeatTableClient,
  type DeviceRuntimeIdentityClient,
} from '@gugu/core'
import { getAgent, listAgents } from '@gugu/core/local/state/agents'
import { AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY } from '@gugu/core/local/state/agentCloudIdentity'
import { awaitPending } from '../../../support/awaitFact'
import { createTestLocalAgent, isolatedGuguEnv, MemoryRuntimeIdentityClient, TEST_AGENT_USER_ID } from '../../../support/deviceRuntimeHarness'

const MACHINE_ID = 'stuck-minting-machine'
const USER_ID = 'user-1'
const OWNER_KEY = 'sessionpage_owner_user_id'

function hostFor(env: NodeJS.ProcessEnv, client: MemoryRuntimeIdentityClient, warn = vi.fn(), activityReconcileIntervalMs = 0) {
  const onAgentRosterRemoved = vi.fn()
  const host = createDeviceRuntimeHostLoop({
    env,
    deviceKind: 'desktop',
    intervalMs: 15,
    superviseIntervalMs: 40,
    activityReconcileIntervalMs,
    orphanRecoveryIntervalMs: 0,
    machineIdentifier: () => MACHINE_ID,
    capabilities: { terminals: [], runtimes: [] },
    authProvider: { getAuth: async () => ({ accessToken: 'token', userId: USER_ID }) },
    makeIdentityClient: () => client as unknown as DeviceRuntimeIdentityClient,
    resolveDeviceId: createLocalDeviceIdResolver({
      deviceKind: 'desktop',
      getAuth: async () => ({ accessToken: 'token', userId: USER_ID }),
      heartbeatClient: () => client as unknown as DeviceHeartbeatTableClient,
      capabilities: async () => ({ terminals: [], runtimes: [] }),
      machineIdentifier: () => MACHINE_ID,
      env,
      warn: () => undefined,
    }),
    runtimeBridge: { create: async () => {}, injectAgentInbox: async () => 'enqueued' as const, stop: async () => {} },
    subscribeCommandWake: ({ onSubscribed }) => { onSubscribed?.(); return () => undefined },
    onAgentRosterRemoved,
    warn,
  })
  return { host, onAgentRosterRemoved }
}

/** The reconcile runs on the activity flight once the host is started; wait for the roster to show its outcome. */
async function reconciled(client: MemoryRuntimeIdentityClient, done: () => Promise<boolean>): Promise<void> {
  while (client.presenceBatchCalls === 0 || !(await done())) await new Promise((resolve) => setTimeout(resolve, 20))
}

const cloudState = async (env: NodeJS.ProcessEnv) => (await getAgent({ guguUserId: TEST_AGENT_USER_ID }, env))?.cache?.[AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]

async function stuckMintingAgent(env: NodeJS.ProcessEnv) {
  await createTestLocalAgent(env, {}, { cache: { [OWNER_KEY]: USER_ID, [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'pending', keep: 'kept' } })
}

describe('presence reconcile and a row still marked as minting', () => {
  test('the cloud has the identity: the row is recorded as landed, and its other keys stay', async () => {
    const env = await isolatedGuguEnv('gugu-stuck-minting-landed-')
    await stuckMintingAgent(env)
    const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
    const { host } = hostFor(env, client)
    try {
      host.start()
      await reconciled(client, async () => (await cloudState(env)) === 'ready')
      expect((await getAgent({ guguUserId: TEST_AGENT_USER_ID }, env))?.cache)
        .toMatchObject({ [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'ready', keep: 'kept', [OWNER_KEY]: USER_ID })
    } finally {
      await host.stop()
    }
  })

  test('a removal hint advances the next presence check but cannot archive a live identity', async () => {
    const env = await isolatedGuguEnv('gugu-archive-wake-')
    await stuckMintingAgent(env)
    const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
    const { host, onAgentRosterRemoved } = hostFor(env, client, vi.fn(), 120_000)
    try {
      host.start()
      await reconciled(client, async () => (await cloudState(env)) === 'ready')
      const before = client.presenceBatchCalls
      host.notifyAgentRemoval()
      await vi.waitFor(() => expect(client.presenceBatchCalls).toBeGreaterThan(before))
      expect(onAgentRosterRemoved).not.toHaveBeenCalled()
      client.presence.set(TEST_AGENT_USER_ID, {
        status: 'presence',
        presence: {
          agent_user_id: TEST_AGENT_USER_ID, account_status: 'removed', desired_status: 'offline', runtime_status: 'offline',
          activity_status: 'idle', agent_status: null, agent_status_detail: null, recent_actions: [], last_action_at: null,
          updated_at: '2026-12-13T13:50:00.000Z',
        },
      })
      host.notifyAgentRemoval()
      await vi.waitFor(() => expect(onAgentRosterRemoved).toHaveBeenCalledWith(
        expect.objectContaining({ gugu_user_id: TEST_AGENT_USER_ID }), 'cloud-removed',
        { userId: TEST_AGENT_USER_ID, removedAt: '2026-12-13T13:50:00.000Z' },
      ))
      expect(onAgentRosterRemoved).toHaveBeenCalledTimes(1)
    } finally {
      await host.stop()
    }
  })

  test('the cloud removed it: the removal reaches this device (its task is archived, the row goes)', async () => {
    const env = await isolatedGuguEnv('gugu-stuck-minting-removed-')
    await stuckMintingAgent(env)
    const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
    client.presence.set(TEST_AGENT_USER_ID, {
      status: 'presence',
      presence: {
        agent_user_id: TEST_AGENT_USER_ID, account_status: 'removed', desired_status: 'offline', runtime_status: 'offline',
        activity_status: 'idle', agent_status: null, agent_status_detail: null, recent_actions: [], last_action_at: null,
        updated_at: '2026-12-13T13:50:00.000Z',
      },
    })
    const { host, onAgentRosterRemoved } = hostFor(env, client)
    try {
      // Control: the row is there and marked as minting before the reconcile.
      expect((await listAgents(env)).map((agent) => agent.cache?.[AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY])).toEqual(['pending'])
      host.start()
      await reconciled(client, async () => (await listAgents(env)).length === 0)
      expect(onAgentRosterRemoved).toHaveBeenCalledWith(
        expect.objectContaining({ gugu_user_id: TEST_AGENT_USER_ID }), 'cloud-removed',
        { userId: TEST_AGENT_USER_ID, removedAt: '2026-12-13T13:50:00.000Z' },
      )
      expect(await listAgents(env)).toEqual([])
    } finally {
      await host.stop()
    }
  })

  test('the cloud does not know it yet (a mint still in flight): the row is left as it is, without a warning', async () => {
    const env = await isolatedGuguEnv('gugu-stuck-minting-inflight-')
    await stuckMintingAgent(env)
    const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
    client.presence.set(TEST_AGENT_USER_ID, { status: 'not_found' })
    const warn = vi.fn()
    const { host } = hostFor(env, client, warn)
    try {
      host.start()
      const asked = client.presenceBatchCalls
      await reconciled(client, async () => client.presenceBatchCalls > asked + 1)
      expect(await cloudState(env)).toBe('pending')
      expect(warn.mock.calls.filter(([message]) => String(message).includes(TEST_AGENT_USER_ID))).toEqual([])
    } finally {
      await host.stop()
    }
  })
})

describe('roster cache writes are per key (@@@cache-patch)', () => {
  test('a later write of other keys keeps a key written meanwhile; null removes a key; nothing left clears the cache', async () => {
    const { updateAgent } = await import('@gugu/core/local/state/agents')
    const env = await isolatedGuguEnv('gugu-cache-patch-')
    await createTestLocalAgent(env, {}, { cache: { [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'pending' } })
    // The landing writes 'ready' while another writer, which read the row before, still holds its own keys to write.
    await updateAgent({ guguUserId: TEST_AGENT_USER_ID }, { cache: { [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'ready' } }, env)
    await updateAgent({ guguUserId: TEST_AGENT_USER_ID }, { cache: { sessionpage_session_id: 's1', parked: 'x' } }, env)
    expect((await getAgent({ guguUserId: TEST_AGENT_USER_ID }, env))?.cache)
      .toEqual({ [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'ready', sessionpage_session_id: 's1', parked: 'x' })
    await updateAgent({ guguUserId: TEST_AGENT_USER_ID }, { cache: { parked: null } }, env)
    expect((await getAgent({ guguUserId: TEST_AGENT_USER_ID }, env))?.cache)
      .toEqual({ [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'ready', sessionpage_session_id: 's1' })
    await updateAgent({ guguUserId: TEST_AGENT_USER_ID }, { cache: { [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: null, sessionpage_session_id: null } }, env)
    expect((await getAgent({ guguUserId: TEST_AGENT_USER_ID }, env))?.cache).toBeNull()
  })
})

test('a pending row disappearing during presence read does not block the sibling removal', async () => {
  const { removeAgents } = await import('@gugu/core/local/state/agents')
  const env = await isolatedGuguEnv('gugu-stale-pending-row-')
  await stuckMintingAgent(env)
  const other = 'other-stuck-agent'
  await createTestLocalAgent(env, { gugu_user_id: other, name: 'Other' }, {
    cache: { [OWNER_KEY]: USER_ID, [AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY]: 'pending' },
  })
  const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
  for (const id of [TEST_AGENT_USER_ID, other]) client.presence.set(id, {
    status: 'presence', presence: {
      agent_user_id: id, account_status: 'removed', desired_status: 'offline', runtime_status: 'offline',
      activity_status: 'idle', agent_status: null, agent_status_detail: null, recent_actions: [], last_action_at: null,
      updated_at: '2026-12-13T13:50:00.000Z',
    },
  })
  const request = Promise.withResolvers<string[]>(), reply = Promise.withResolvers<void>()
  const after = Promise.withResolvers<void>()
  let first = true
  const original = client.rpc.bind(client)
  vi.spyOn(client, 'rpc').mockImplementation(async (name, args) => {
    if (name !== 'get_agent_presence_batch') return original(name, args)
    if (!first) { await after.promise; return original(name, args) }
    first = false
    request.resolve(args.p_agent_user_ids as string[])
    await reply.promise
    return original(name, args)
  })
  const warn = vi.fn()
  const { host, onAgentRosterRemoved } = hostFor(env, client, warn)
  host.start()
  try {
    const candidates = await Promise.race([request.promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no presence request')), 1500))])
    expect(candidates).toEqual([TEST_AGENT_USER_ID, other])
    await removeAgents((row) => row.gugu_user_id === TEST_AGENT_USER_ID, env)
    reply.resolve()
    // Wait for the sibling's removal itself: an unrelated host warning (a slow tick) is not the end of this reconcile.
    await vi.waitFor(() => expect(onAgentRosterRemoved).toHaveBeenCalled(), { timeout: 1000 })
    expect(warn.mock.calls.flat().join(' ')).not.toContain('does not exist')
    expect(onAgentRosterRemoved).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ gugu_user_id: other }), 'cloud-removed', expect.objectContaining({ userId: other }),
    )
  } finally {
    reply.resolve()
    after.resolve()
    await host.stop()
  }
})

test('more than one presence batch: the batches are asked side by side, one call each', async () => {
  const env = await isolatedGuguEnv('gugu-presence-batches-')
  // 201 agents = two batches of `get_agent_presence_batch` (200 a call).
  for (let i = 0; i <= 200; i++) {
    await createTestLocalAgent(env, { gugu_user_id: `batch-agent-${i}`, name: `Batch ${i}` }, { cache: { [OWNER_KEY]: USER_ID } })
  }
  const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
  const original = client.rpc.bind(client)
  let inFlight = 0, maxInFlight = 0
  const sizes: number[] = []
  // Two separately timed facts: when the first batch is asked (start-up, as slow as the machine makes it), and
  // whether the second is asked while the first is still unanswered. Batches read side by side are all asked in
  // the pass that asks the first, so one event-loop turn later both are in flight. Read one after the other, the
  // second waits for the first: the first is then released unanswered by the other, and the count stays 1.
  const firstAsked = Promise.withResolvers<void>(), sideBySide = Promise.withResolvers<void>()
  vi.spyOn(client, 'rpc').mockImplementation(async (name, args) => {
    if (name !== 'get_agent_presence_batch') return original(name, args)
    sizes.push((args.p_agent_user_ids as string[]).length)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    if (sizes.length === 1) {
      firstAsked.resolve()
      setImmediate(() => sideBySide.resolve())
    }
    await sideBySide.promise
    inFlight -= 1
    return original(name, args)
  })
  const { host } = hostFor(env, client)
  try {
    host.start()
    await awaitPending('the first presence batch is asked', firstAsked.promise)
    await sideBySide.promise
    expect(maxInFlight).toBe(2)
    expect(sizes.slice(0, 2)).toEqual([200, 1])
  } finally {
    sideBySide.resolve()
    await host.stop()
  }
})
