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
import { recordBirthSeat, retrySessionpageBirthGroupJoin } from '../../../../apps/desktop/electron/sessionpage/sessionpage-birth-group-join'

const folder = { deviceId: 'selected-computer', path: '/work/new' }
const group = { chatId: 'group', asTask: true, folder }
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never
const input = { env: {}, ownerUserId: 'owner', agentUserId: 'agent', sessionId: 'session', group, seated: true, accessToken: '', log }

describe('the selected folder follows the successful group admission', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    calls.join.mockResolvedValue({ status: 'joined' })
  })

  it('mounts and then records the successful choice under this owner and group; the mint already seated it', async () => {
    expect(await recordBirthSeat(input)).toBe('group')
    expect(calls.join).not.toHaveBeenCalled()
    expect(calls.mount).toHaveBeenCalledExactlyOnceWith({}, { chatId: 'group', ...folder })
    expect(calls.mount.mock.invocationCallOrder[0]).toBeLessThan(calls.settings.mock.invocationCallOrder[0]!)
    const [, owner, , , edit] = calls.settings.mock.calls[0]!
    expect(owner).toBe('owner')
    expect(edit({ another: 'kept' })).toEqual({ another: 'kept', group: folder })
  })

  it('leaves group folders alone when the Agent has no explicit folder or awaits group approval', async () => {
    await recordBirthSeat({ ...input, group: { chatId: 'group', asTask: true } })
    expect(await recordBirthSeat({ ...input, seated: false })).toBe('')
    expect(calls.mount).not.toHaveBeenCalled()
    expect(calls.settings).not.toHaveBeenCalled()
  })

  it('a join an older client recorded as refused: the retry joins again and refuses again, the folder stays unsaved', async () => {
    calls.join.mockRejectedValueOnce(new Error('group is full'))
    const cache = { sessionpage_birth_group_join_failed: { chatId: 'group', asTask: true, folder, reason: 'group is full' } }
    calls.roster.mockResolvedValue({ gugu_user_id: 'agent', cache })
    await retrySessionpageBirthGroupJoin('session', {}, { userId: 'owner', accessToken: '' }, log)
    expect(calls.mount).not.toHaveBeenCalled()
    expect(calls.settings).not.toHaveBeenCalled()
  })

  it('keeps the seat and retries an unsuccessful mount without remembering it early', async () => {
    calls.mount.mockRejectedValueOnce(new Error('mount unavailable'))
    expect(await recordBirthSeat(input)).toBe('group')
    expect(calls.settings).not.toHaveBeenCalled()
    calls.roster.mockResolvedValue({ gugu_user_id: 'agent', cache: calls.update.mock.calls[0]![1].cache })
    await retrySessionpageBirthGroupJoin('session', {}, { userId: 'owner', accessToken: '' }, log)
    expect(calls.settings).toHaveBeenCalledTimes(1)
  })
})
