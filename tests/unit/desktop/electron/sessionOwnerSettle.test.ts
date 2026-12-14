// A session an earlier build carried over to another account (#4277 parking: the other account got its own agent for
// it) goes back to the account that created it, at start. The other account's agent is archived on this computer, not
// removed; the creator's parked agent is bound again; sessions get the owner their records name.
import { expect, it, vi } from 'vitest'
import * as core from '@gugu/core'
import { isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

const owners = vi.hoisted(() => new Map<string, string | null>())
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/session-owner', () => ({
  backfillSessionOwners: (creators: Map<string, string>) => {
    let filled = 0
    for (const [id, owner] of creators) if (owners.has(id) && owners.get(id) === null) { owners.set(id, owner); filled++ }
    return filled
  },
  sessionOwners: () => new Map(owners),
}))
const unregistered = vi.hoisted(() => [] as string[])
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-registry', () => ({
  unregisterEmdashAgent: (id: string) => unregistered.push(id),
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/local-session-delivery', () => ({
  unregisterLocalSessionDeliveryForAgent: () => undefined,
}))

const { settleSessionOwners } = await import('../../../../apps/desktop/electron/sessionpage/session-owner-settle')
const { releasedArchivalState } = await import('../../../../apps/desktop/electron/sessionpage/released-agent')

const SESSION = 'emdash_session_id'
const PARKED = 'sessionpage_parked_session_id'
const OWNER = 'sessionpage_owner_user_id'

async function agent(env: NodeJS.ProcessEnv, id: string, cache: Record<string, unknown>) {
  await core.createAgent({ name: id, agent_type: 'codex', path: '/p', gugu_user_id: id }, env)
  await core.updateAgent({ guguUserId: id }, { cache }, env)
  await new Promise((resolve) => setTimeout(resolve, 5)) // distinct created_at, in creation order
}
const row = async (env: NodeJS.ProcessEnv, id: string) =>
  (await core.listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === id)

it('returns a carried session to its creator and gives every session the owner its records name', async () => {
  const env = await isolatedGuguEnv('session-owner-settle')
  owners.clear()
  owners.set('carried', null).set('removed-only', null).set('of-bob', 'bob').set('nobody', null)
  // alice created `carried`; bob signed in later and got his own agent for it, alice's parked.
  await agent(env, 'alice-1', { [OWNER]: 'alice', [PARKED]: 'carried' })
  await agent(env, 'bob-1', { [OWNER]: 'bob', [SESSION]: 'carried' })
  await agent(env, 'bob-2', { [OWNER]: 'bob', [SESSION]: 'of-bob' })
  await core.recordReapedAgents([{ gugu_user_id: 'gone', name: 'gone', reaped_at: '2026-12-01T00:00:00Z', conversation_id: 'removed-only', owner_user_id: 'carol' }], env)

  await settleSessionOwners(env)

  expect(Object.fromEntries(owners)).toEqual({ carried: 'alice', 'removed-only': 'carol', 'of-bob': 'bob', nobody: null })
  expect(await row(env, 'alice-1')).toMatchObject({ cache: { [SESSION]: 'carried' } })
  expect((await row(env, 'alice-1'))?.cache?.[PARKED]).toBeUndefined()
  // bob's agent is archived here and keeps which session it was minted for; nothing is removed.
  expect(await row(env, 'bob-1')).toMatchObject({ status: 'archived', cache: { [PARKED]: 'carried', [OWNER]: 'bob' } })
  expect((await row(env, 'bob-1'))?.cache?.[SESSION]).toBeUndefined()
  expect(await row(env, 'bob-2')).toMatchObject({ cache: { [SESSION]: 'of-bob' } })
  expect(unregistered).toEqual(['bob-1'])
  // For bob, his agent's own session is archived since the release, so his account's sidebar drops it once published.
  const released = releasedArchivalState((await row(env, 'bob-1'))!)
  expect(released).toMatchObject({ sessionId: 'carried', revision: 1, intervals: [{ restoredAt: null }] })
  expect(released?.intervals[0]?.archivedAt).toBe(released?.archivedAt)
  expect(releasedArchivalState((await row(env, 'alice-1'))!)).toBeNull()
  expect(releasedArchivalState((await row(env, 'bob-2'))!)).toBeNull()

  // Settled: a second start changes nothing.
  const before = JSON.stringify(await core.listAgents(env, { includeGuests: true }))
  await settleSessionOwners(env)
  expect(JSON.stringify(await core.listAgents(env, { includeGuests: true }))).toBe(before)
  expect(unregistered).toEqual(['bob-1'])
})
