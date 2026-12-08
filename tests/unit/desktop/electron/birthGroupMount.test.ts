import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  join: vi.fn(), mount: vi.fn(), settings: vi.fn(), update: vi.fn(), roster: vi.fn(), clear: vi.fn(),
}))
vi.mock('@main/core/sessions/session-birth-group', () => ({ clearBirthFolder: calls.clear }))
vi.mock('@gugu/core/cloud/groupAdmin', () => ({ createGroupAdmin: () => ({ addAgent: calls.join }) }))
vi.mock('@gugu/core/cloud/groupMounts', async (load) => ({
  ...await load<typeof import('@gugu/core/cloud/groupMounts')>(), mountGroupFolder: calls.mount,
}))
vi.mock('@gugu/core/cloud/userSettings', () => ({ updateUserSettingsKey: calls.settings }))
vi.mock('@gugu/core', () => ({ listAgents: async () => [], updateAgent: calls.update }))
vi.mock('@main/core/sessionpage/sessionpage-session-agent', async (importOriginal) => ({
  ...await importOriginal<typeof import('@main/core/sessionpage/sessionpage-session-agent')>(),
  localAgentForSession: calls.roster,
}))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeChatClient: () => ({}), makeIdentityClient: () => ({}) }))
import { joinBirthGroup, retrySessionpageBirthGroupJoin } from '../../../../apps/desktop/electron/sessionpage/sessionpage-birth-group-join'

const folder = { deviceId: 'selected-computer', path: '/work/new' }
const group = { chatId: 'group', asTask: true, folder }
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never
const input = { env: {}, ownerUserId: 'owner', agentUserId: 'agent', sessionId: 'session', group, accessToken: '', log }

describe('the selected folder follows the successful group admission', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    calls.join.mockResolvedValue({ status: 'joined' })
  })

  it('mounts and then records the successful choice under this owner and group', async () => {
    expect(await joinBirthGroup(input)).toBe('group')
    expect(calls.mount).toHaveBeenCalledExactlyOnceWith({}, { chatId: 'group', ...folder })
    expect(calls.join.mock.invocationCallOrder[0]).toBeLessThan(calls.mount.mock.invocationCallOrder[0]!)
    expect(calls.mount.mock.invocationCallOrder[0]).toBeLessThan(calls.settings.mock.invocationCallOrder[0]!)
    const [, owner, , , edit] = calls.settings.mock.calls[0]!
    expect(owner).toBe('owner')
    expect(edit({ another: 'kept' })).toEqual({ another: 'kept', group: folder })
  })

  it('leaves group folders alone when the Agent has no explicit folder or awaits group approval', async () => {
    await joinBirthGroup({ ...input, group: { chatId: 'group', asTask: true } })
    calls.join.mockResolvedValue({ status: 'pending_approval' })
    expect(await joinBirthGroup(input)).toBe('')
    expect(calls.mount).not.toHaveBeenCalled()
    expect(calls.settings).not.toHaveBeenCalled()
  })

  it('discards the folder intent on refusal, including a later retry of group admission', async () => {
    calls.join.mockRejectedValueOnce(new Error('group is full'))
    expect(await joinBirthGroup(input)).toBe('')
    expect(calls.clear).toHaveBeenCalledExactlyOnceWith('session')
    const cache = calls.update.mock.calls[0]![1].cache
    expect(Object.values(cache)).toEqual([{ chatId: 'group', asTask: true, reason: 'group is full' }])
    calls.roster.mockResolvedValue({ gugu_user_id: 'agent', cache })
    await retrySessionpageBirthGroupJoin('session', {}, { userId: 'owner', accessToken: '' }, log)
    expect(calls.mount).not.toHaveBeenCalled()
    expect(calls.settings).not.toHaveBeenCalled()
  })

  it('keeps the seat and retries an unsuccessful mount without remembering it early', async () => {
    calls.mount.mockRejectedValueOnce(new Error('mount unavailable'))
    expect(await joinBirthGroup(input)).toBe('group')
    expect(calls.settings).not.toHaveBeenCalled()
    calls.roster.mockResolvedValue({ gugu_user_id: 'agent', cache: calls.update.mock.calls[0]![1].cache })
    await retrySessionpageBirthGroupJoin('session', {}, { userId: 'owner', accessToken: '' }, log)
    expect(calls.settings).toHaveBeenCalledTimes(1)
  })
})
