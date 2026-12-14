import { expect, it, vi } from 'vitest'
import { listAgents, writeAgentName } from '@gugu/core'
import type { ProvisionedSessionpageAgentOneTrip } from '@gugu/core/cloud/ownedAgent'
import { isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'
import { type HostIpc, setHostIpc } from '@main/lib/host-ipc'
import {
  awaitSessionpageCloudIdentity, provisionSessionpageAgentForSession,
} from '../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning'

// No session database here: the session is this account's (session-owner.db.test.ts covers the claim).
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/session-owner', async (importOriginal) => ({
  ...await importOriginal<object>(), claimSessionForAccount: () => {}, fillSessionOwner: () => {},
}))

// @@@late-cloud-name — the mint's answer was asked before a rename confirmed meanwhile: it must not take the name back.
it('a mint answer arriving after a confirmed local rename does not take the name back', async () => {
  const ipcMain = { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, removeListener: () => undefined }
  setHostIpc({ ipcMain, broadcast: () => undefined, createMessageChannel: () => { throw new Error('no channels here') } } as unknown as HostIpc)
  const env = await isolatedGuguEnv('gugu-late-mint-name-')
  const answer = Promise.withResolvers<ProvisionedSessionpageAgentOneTrip>()
  const provisionOneTrip = vi.fn(() => answer.promise)
  const provisioned = await provisionSessionpageAgentForSession(
    { sessionId: 'task-1', providerId: 'codex', surface: 'acp', cwd: '', displayName: 'Agent 1' },
    { getAuth: async () => ({ accessToken: 'test-token', refreshToken: '', userId: 'owner' }), resolveDeviceId: async () => 'device', provisionOneTrip, env },
  )
  if (!provisioned) throw new Error('no identity provisioned')
  const id = provisioned.guguAgentUserId
  await vi.waitFor(() => expect(provisionOneTrip).toHaveBeenCalledOnce())
  await writeAgentName(id, 'Landing page', 'local', env)
  await writeAgentName(id, 'Landing page', 'published', env)
  answer.resolve({ agentId: id, displayName: 'Agent 2', chatStatus: null })
  await awaitSessionpageCloudIdentity(id)
  expect((await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === id)?.name).toBe('Landing page')
})
