import { expect, it, vi } from 'vitest'
import * as core from '@gugu/core'
import { releaseAgentLocalFootprint } from '../../../../apps/desktop/electron/sessionpage/agent-local-footprint'
import {
  SESSIONPAGE_SESSION_CACHE_KEY,
  SESSIONPAGE_PARKED_SESSION_CACHE_KEY,
  SESSIONPAGE_OWNER_CACHE_KEY,
} from '../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

// Permanent delete releases an already-removed identity once more (an archive can stop between recording the removal and
// releasing it). A release after a completed one must change nothing: the roster row stays gone, and the tombstone keeps
// the session it was written with, so that session is never re-provisioned.
it('releasing a removed identity a second time leaves the roster and the first tombstone as they were', async () => {
  const env = await isolatedGuguEnv('release-twice')
  await core.createAgent({ name: 'Gone', agent_type: 'codex', path: '/p', gugu_user_id: 'agent-gone' }, env)
  await core.updateAgent({ guguUserId: 'agent-gone' }, { cache: { [SESSIONPAGE_SESSION_CACHE_KEY]: 'session-1' } }, env)

  await releaseAgentLocalFootprint({ agentUserId: 'agent-gone', identityRemoved: true, env })
  const tombstones = await core.listReapedAgents(env)
  expect(tombstones).toEqual([expect.objectContaining({ gugu_user_id: 'agent-gone', conversation_id: 'session-1' })])

  await releaseAgentLocalFootprint({ agentUserId: 'agent-gone', identityRemoved: true, env })
  expect(await core.listAgents(env, { includeGuests: true })).toEqual([])
  expect(await core.listReapedAgents(env)).toEqual(tombstones)
})

it.each([
  ['recordReapedAgents', SESSIONPAGE_SESSION_CACHE_KEY],
  ['removeAgents', SESSIONPAGE_PARKED_SESSION_CACHE_KEY],
] as const)('keeps the binding recoverable when %s fails', async (step, key) => {
  const env = await isolatedGuguEnv('release-interrupted')
  const cache = { [key]: 'session-1', [SESSIONPAGE_OWNER_CACHE_KEY]: 'owner' }
  const { gugu_user_id: agentUserId } = await createTestLocalAgent(env, {}, { cache })
  const release = () => releaseAgentLocalFootprint({ agentUserId, identityRemoved: true, env })
  const binding = { gugu_user_id: agentUserId, conversation_id: 'session-1', owner_user_id: 'owner' }
  const fault = new Error('write failed')
  const failing = vi.spyOn(core, step).mockRejectedValueOnce(fault)
  try {
    await expect(release()).rejects.toBe(fault)
  } finally {
    failing.mockRestore()
  }
  expect(await core.listAgents(env)).toMatchObject([{ gugu_user_id: agentUserId, cache }])
  expect(await core.listReapedAgents(env)).toMatchObject(step === 'removeAgents' ? [binding] : [])

  await release()
  expect(await core.listAgents(env)).toEqual([])
  expect(await core.listReapedAgents(env)).toMatchObject([binding])
})

it('automatic archival keeps the binding without writing a tombstone', async () => {
  const env = await isolatedGuguEnv('release-archive')
  const cache = { [SESSIONPAGE_SESSION_CACHE_KEY]: 'session-1' }
  const { gugu_user_id: agentUserId } = await createTestLocalAgent(env, {}, { cache })
  await releaseAgentLocalFootprint({ agentUserId, identityRemoved: false, env })
  expect(await core.listAgents(env)).toMatchObject([{ status: 'archived', cache }])
  expect(await core.listReapedAgents(env)).toEqual([])
})
