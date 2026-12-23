// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

const onboardedAt = vi.fn()
const rpc = vi.fn()
vi.mock('./identityReadAdapter', () => ({ readOwnOnboardedAt: () => onboardedAt() }))
vi.mock('./supabase', () => ({ identityDb: { rpc: (name: string) => rpc(name) } }))
vi.mock('./ownSettings', () => ({ updateOwnSettingsKey: vi.fn() }))

const { enterFirstRun } = await import('./firstRun')

beforeEach(() => { onboardedAt.mockReset(); rpc.mockReset() })

it('records a new account as through on its first entry, with no page in between', async () => {
  onboardedAt.mockResolvedValue(null)
  rpc.mockResolvedValue({ data: '2026-12-23T00:00:00Z', error: null })
  expect(await enterFirstRun('u')).toBe(true)
  expect(rpc).toHaveBeenCalledWith('finish_first_run')
})

it('writes nothing for an account already through', async () => {
  onboardedAt.mockResolvedValue('2026-12-01T00:00:00Z')
  expect(await enterFirstRun('u')).toBe(false)
  expect(rpc).not.toHaveBeenCalled()
})

it.each([
  ['the write fails', { data: null, error: { message: 'offline' } }],
  ['no row was written', { data: null, error: null }],
])('does not pass as through when %s', async (_name, answer) => {
  onboardedAt.mockResolvedValue(null)
  rpc.mockResolvedValue(answer)
  await expect(enterFirstRun('u')).rejects.toThrow()
})
