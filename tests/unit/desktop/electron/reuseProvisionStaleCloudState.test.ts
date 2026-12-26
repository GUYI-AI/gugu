// Two provisions of one session that reuse its roster row while its identity is still marked as minting (the second
// start right after the first, or the start path running twice). The first one's cloud retry lands and records 'ready'
// after the second one read the row and before it wrote: the second one's write must not put 'pending' back
// (that row was never reconciled again, so a later removal never archived its task).
import { describe, expect, it, vi } from 'vitest'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

const gate = vi.hoisted(() => ({
  /** Set when provision B starts: its first roster read is held until A's cloud answer has been written. */
  holdNextRead: null as null | (() => Promise<void>),
}))
vi.mock('@gugu/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@gugu/core')>()
  return {
    ...core,
    listAgents: async (...args: Parameters<typeof core.listAgents>) => {
      const snapshot = await core.listAgents(...args)
      const hold = gate.holdNextRead
      if (hold) {
        gate.holdNextRead = null
        await hold()
      }
      return snapshot
    },
  }
})
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeChatClient: () => ({ rpc: async () => ({ data: null, error: null }) }),
  makeIdentityClient: () => ({ rpc: async () => ({ data: null, error: null }) }),
}))

const { listAgents } = await import('@gugu/core')
const { provisionSessionpageAgentForSession } = await import('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning')

const AGENT = 'agent-stale-reuse'
const OWNER = 'owner-1'
const SESSION = 'session-stale-reuse'
const CLOUD_STATE = 'sessionpage_cloud_identity_state'

const cloudState = async (env: NodeJS.ProcessEnv, agentId: string) =>
  (await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === agentId)?.cache?.[CLOUD_STATE]

describe('a reuse provision that read the row before a landing', () => {
  it.each([false, true])('preserves the confirmed landing when a group joins: %s', async (joined) => {
    const agentId = `${AGENT}-${joined}`, sessionId = `${SESSION}-${joined}`
    const env = await isolatedGuguEnv('gugu-stale-reuse-')
    await createTestLocalAgent(env, { gugu_user_id: agentId, name: 'Codex 2' }, {
      cache: {
        emdash_session_id: sessionId,
        sessionpage_owner_user_id: OWNER,
        sessionpage_direct_chat_id: 'dm-1',
        sessionpage_group_chat_id: '',
        [CLOUD_STATE]: 'pending',
      },
    })
    // A's retry answers when released; every later trip (B's own retry) never answers, so it cannot mask the result.
    const firstAnswer = Promise.withResolvers<{ agentId: string; displayName: string; chatStatus: string | null }>()
    let trips = 0
    const deps = {
      env,
      getAuth: async () => ({ accessToken: 'token', refreshToken: 'refresh', userId: OWNER }),
      resolveDeviceId: async () => 'device-1',
      provisionOneTrip: () => (++trips === 1 ? firstAnswer.promise : new Promise<never>(() => undefined)),
    }
    const info = { sessionId, providerId: 'codex', surface: 'acp' as const, cwd: '/work', ...(joined ? { birthGroup: { chatId: 'new-group', asTask: true } } : {}), lifecycle: 'resume' as const, deferProvisionedEvent: true }

    await provisionSessionpageAgentForSession(info, deps)
    expect(trips, 'A found the row minting and retried its landing').toBe(1)

    gate.holdNextRead = async () => {
      firstAnswer.resolve({ agentId: agentId, displayName: 'Codex 2', chatStatus: joined ? 'joined' : null })
      await vi.waitFor(async () => expect(await cloudState(env, agentId)).toBe('ready'), { timeout: 1500 })
      if (joined) {
        const mid = (await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === agentId)
        expect(mid?.cache?.sessionpage_group_chat_id).toBe('new-group')
      }
    }
    const reused = await provisionSessionpageAgentForSession(info, deps)
    expect(gate.holdNextRead, 'B read the row before the landing was written').toBeNull()

    expect(await cloudState(env, agentId)).toBe('ready')
    if (joined) {
      const after = (await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === agentId)
      expect(after?.cache?.sessionpage_group_chat_id).toBe('new-group')
      expect(reused?.chatContext).toMatchObject({ chatId: 'new-group', membership: 'member' })
    }
  })
})

it('records the project of a session on a cloud computer as on any machine', async () => {
  const env = { ...await isolatedGuguEnv('gugu-cloud-project-'), GUGU_CLOUD_COMPUTER: '1' }
  await createTestLocalAgent(env, { gugu_user_id: 'agent-cloud', name: 'Codex 3' }, {
    cache: { emdash_session_id: 'session-cloud', sessionpage_owner_user_id: OWNER, sessionpage_direct_chat_id: 'dm-1', [CLOUD_STATE]: 'ready' },
  })
  await provisionSessionpageAgentForSession({ sessionId: 'session-cloud', projectId: 'project-1', providerId: 'codex', surface: 'acp', cwd: '/work', lifecycle: 'resume', deferProvisionedEvent: true }, {
    env, getAuth: async () => ({ accessToken: 'token', refreshToken: 'refresh', userId: OWNER }), resolveDeviceId: async () => 'device-1', provisionOneTrip: () => new Promise<never>(() => undefined),
  })
  expect((await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === 'agent-cloud')?.cache?.emdash_project_id).toBe('project-1')
})
