// @vitest-environment jsdom
// Outside the China edition a name change writes the sign-in first and shows the server's own words, as before.
import { expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as string[])
vi.mock('../../../apps/desktop/src/lib/supabase', async original => ({
  ...await original<object>(),
  supabase: { auth: { updateUser: async () => { calls.push('sign-in'); return { error: null } } } },
  identityDb: { from: () => ({ update: () => ({ eq: async () => { calls.push('profile'); return { error: { message: 'row is locked' } } } }) }) },
}))

const { authService } = await import('../../../apps/desktop/src/lib/auth')

it('writes the sign-in first and returns the profile error as it came', async () => {
  await expect(authService.updateNickname('me', 'name')).resolves.toEqual({ success: false, error: 'row is locked' })
  expect(calls).toEqual(['sign-in', 'profile'])
})
