import { expect, it } from 'vitest'
import { createAgent, listAgents, listReapedAgents, updateAgent } from '@gugu/core'
import { releaseAgentLocalFootprint } from '../../../../apps/desktop/electron/sessionpage/agent-local-footprint'
import { SESSIONPAGE_SESSION_CACHE_KEY } from '../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent'
import { isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'

// Permanent delete releases an already-removed identity once more (an archive can stop between recording the removal and
// releasing it). A release after a completed one must change nothing: the roster row stays gone, and the tombstone keeps
// the session it was written with, so that session is never re-provisioned.
it('releasing a removed identity a second time leaves the roster and the first tombstone as they were', async () => {
  const env = await isolatedGuguEnv('release-twice')
  await createAgent({ name: 'Gone', agent_type: 'codex', path: '/p', gugu_user_id: 'agent-gone' }, env)
  await updateAgent({ guguUserId: 'agent-gone' }, { cache: { [SESSIONPAGE_SESSION_CACHE_KEY]: 'session-1' } }, env)

  await releaseAgentLocalFootprint({ agentUserId: 'agent-gone', identityRemoved: true, env })
  const tombstones = await listReapedAgents(env)
  expect(tombstones).toEqual([expect.objectContaining({ gugu_user_id: 'agent-gone', conversation_id: 'session-1' })])

  await releaseAgentLocalFootprint({ agentUserId: 'agent-gone', identityRemoved: true, env })
  expect(await listAgents(env, { includeGuests: true })).toEqual([])
  expect(await listReapedAgents(env)).toEqual(tombstones)
})
