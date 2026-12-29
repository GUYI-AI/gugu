// The cloud refuses a status write for an agent this account may no longer write for. It used to be dropped from the
// roster on the spot, whatever the reason: an archived agent that was working kept its session running here, and no
// later reconcile could find it (the window's own hint usually came first and hid this; a Gugu server has no window).
import { describe, expect, test, vi } from 'vitest'
import { createDeviceRuntimeHostLoop, createLocalDeviceIdResolver, type DeviceHeartbeatTableClient, type DeviceRuntimeIdentityClient } from '@gugu/core'
import { listAgents } from '@gugu/core/local/state/agents'
import { createTestLocalAgent, isolatedGuguEnv, MemoryRuntimeIdentityClient, TEST_AGENT_USER_ID } from '../../../support/deviceRuntimeHarness'

const USER_ID = 'user-1', REMOVED_AT = '2026-12-13T13:50:00.000Z'
const removed = { status: 'presence', presence: { agent_user_id: TEST_AGENT_USER_ID, account_status: 'removed', desired_status: 'offline', runtime_status: 'offline',
  activity_status: 'idle', agent_status: null, agent_status_detail: null, recent_actions: [], last_action_at: null, updated_at: REMOVED_AT } }

/** A host whose agent is reconciled and idle, and whose cloud then refuses every status write. */
async function refusing(name: string) {
  const env = await isolatedGuguEnv(name)
  await createTestLocalAgent(env, {}, { cache: { sessionpage_owner_user_id: USER_ID } })
  const client = new MemoryRuntimeIdentityClient([], { insertError: 'insert is not used here', singleError: 'single is not used here' })
  const cloud = { refuses: false, presenceError: null as string | null }, answer = client.rpc.bind(client)
  client.rpc = async (fn, args) => cloud.refuses && fn === 'set_agent_runtime_state' ? { data: null, error: { message: 'agent runtime state is not writable by current user' } }
    : cloud.presenceError && fn === 'get_agent_presence_batch' ? { data: null, error: { message: cloud.presenceError } } : answer(fn, args)
  let status: 'idle' | 'running' = 'idle', changed = () => {}
  const onAgentRosterRemoved = vi.fn(), getAuth = async () => ({ accessToken: 'token', userId: USER_ID }), machineIdentifier = () => name
  const host = createDeviceRuntimeHostLoop({
    env, deviceKind: 'desktop', intervalMs: 15, superviseIntervalMs: 40, activityReconcileIntervalMs: 120_000, orphanRecoveryIntervalMs: 0,
    machineIdentifier, capabilities: { runtimes: [] }, authProvider: { getAuth }, makeIdentityClient: () => client as unknown as DeviceRuntimeIdentityClient,
    resolveDeviceId: createLocalDeviceIdResolver({ deviceKind: 'desktop', getAuth, heartbeatClient: () => client as unknown as DeviceHeartbeatTableClient,
      capabilities: () => ({ runtimes: [] }), machineIdentifier, env, warn: () => undefined }),
    runtimeBridge: { create: async () => {}, injectAgentInbox: async () => 'enqueued' as const, stop: async () => {},
      agentStatus: () => ({ status, detail: null }) as never, onAgentStatusChanged: (listener) => { changed = listener as () => void; return () => {} } },
    subscribeCommandWake: ({ onSubscribed }) => { onSubscribed?.(); return () => undefined },
    onAgentRosterRemoved, warn: () => undefined,
  })
  host.start()
  await vi.waitFor(() => expect(client.presenceBatchCalls).toBeGreaterThan(0))
  const works = () => { cloud.refuses = true; status = status === 'idle' ? 'running' : 'idle'; changed() }
  return { env, client, cloud, host, works, onAgentRosterRemoved }
}

describe('a status write the cloud refuses', () => {
  test('for a removed agent ends its session with the receipt, long before the periodic reconcile is due', async () => {
    const { env, client, host, works, onAgentRosterRemoved } = await refusing('gugu-refused-removed-')
    try {
      client.presence.set(TEST_AGENT_USER_ID, removed)
      works()
      await vi.waitFor(() => expect(onAgentRosterRemoved).toHaveBeenCalled())
      await vi.waitFor(async () => expect(await listAgents(env)).toEqual([]))
      expect(onAgentRosterRemoved.mock.calls).toEqual([[expect.objectContaining({ gugu_user_id: TEST_AGENT_USER_ID }), 'cloud-removed', { userId: TEST_AGENT_USER_ID, removedAt: REMOVED_AT }]])
    } finally { await host.stop() }
  })

  test('for an agent this account can no longer read drops its row, as before', async () => {
    const { env, client, host, works, onAgentRosterRemoved } = await refusing('gugu-refused-gone-')
    try {
      client.presence.set(TEST_AGENT_USER_ID, { status: 'unauthorized' })
      works()
      await vi.waitFor(async () => expect(await listAgents(env)).toEqual([]))
      // The row goes first; the host is told a moment later.
      await vi.waitFor(() => expect(onAgentRosterRemoved.mock.calls).toEqual([[expect.objectContaining({ gugu_user_id: TEST_AGENT_USER_ID }), 'cloud-gone']]))
    } finally { await host.stop() }
  })

  test('drops nothing while the cloud does not say why, and asks again', async () => {
    const { env, client, cloud, host, works, onAgentRosterRemoved } = await refusing('gugu-refused-silent-')
    try {
      cloud.presenceError = 'unavailable'
      client.presence.set(TEST_AGENT_USER_ID, removed)
      works()
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(await listAgents(env)).toHaveLength(1)
      expect(onAgentRosterRemoved).not.toHaveBeenCalled()
      cloud.presenceError = null
      await vi.waitFor(() => expect(onAgentRosterRemoved).toHaveBeenCalledWith(expect.anything(), 'cloud-removed', expect.anything()))
    } finally { await host.stop() }
  })
})
