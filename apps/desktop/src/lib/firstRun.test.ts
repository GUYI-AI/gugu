// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

const onboardedAt = vi.fn()
const rpc = vi.fn()
const serverNow = vi.fn(() => Date.now())
vi.mock('@gugu/core/shared/serverClock', () => ({ serverNow: () => serverNow() }))
vi.mock('./identityReadAdapter', () => ({ readOwnOnboardedAt: () => onboardedAt() }))
vi.mock('./supabase', () => ({ identityDb: { rpc: (name: string) => rpc(name) } }))
vi.mock('./ownSettings', () => ({ updateOwnSettingsKey: vi.fn() }))

const { enterFirstRun } = await import('./firstRun')

beforeEach(() => { onboardedAt.mockReset(); rpc.mockReset() })

it('records a new account as through on its first entry, with no page in between', async () => {
  onboardedAt.mockResolvedValue(null)
  rpc.mockResolvedValue({ data: '2026-12-23T00:00:00Z', error: null })
  expect(await enterFirstRun('u')).toEqual({ firstTime: true, newAccount: true })
  expect(rpc).toHaveBeenCalledWith('finish_first_run')
})

it('writes nothing for an account already through', async () => {
  onboardedAt.mockResolvedValue(new Date(Date.now() - 86_400_000).toISOString())
  expect(await enterFirstRun('u')).toEqual({ firstTime: false, newAccount: false })
  expect(rpc).not.toHaveBeenCalled()
})

it('still counts an account recorded moments ago as new, as after the first sign-in relaunch', async () => {
  onboardedAt.mockResolvedValue(new Date(Date.now() - 5_000).toISOString())
  expect(await enterFirstRun('u')).toEqual({ firstTime: false, newAccount: true })
})

it('tells a new account by the server clock, however far off this computer is', async () => {
  const server = Date.now() - 3_600_000
  serverNow.mockReturnValueOnce(server)
  onboardedAt.mockResolvedValue(new Date(server - 5_000).toISOString())
  expect(await enterFirstRun('u')).toEqual({ firstTime: false, newAccount: true })
})

it.each([
  ['the write fails', { data: null, error: { message: 'offline' } }],
  ['no row was written', { data: null, error: null }],
])('does not pass as through when %s', async (_name, answer) => {
  onboardedAt.mockResolvedValue(null)
  rpc.mockResolvedValue(answer)
  await expect(enterFirstRun('u')).rejects.toThrow()
})
