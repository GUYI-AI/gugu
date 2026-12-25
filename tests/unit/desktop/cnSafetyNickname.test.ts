// @vitest-environment jsdom
// China edition: a name the content rules refuse is said in words, and is not left on the sign-in either.
// (The overseas build keeps its own order: see accountNickname.test.ts.)
import { expect, it, vi } from 'vitest'

const { updateUser } = vi.hoisted(() => ({ updateUser: vi.fn().mockResolvedValue({ error: null }) }))
const refused = { message: 'content_rejected', code: '42501', hint: 'content_rejected' }
vi.mock('@gugu/core/shared/region', async original => ({ ...await original<object>(), CN_BUILD: true }))
vi.mock('../../../apps/desktop/src/lib/supabase', async original => ({
  ...await original<object>(),
  supabase: { auth: { updateUser } },
  identityDb: { from: () => ({ update: () => ({ eq: async () => ({ error: refused }) }) }) },
}))

const { authService } = await import('../../../apps/desktop/src/lib/auth')
const { i18n } = await import('../../../apps/desktop/src/i18n')

it('refuses the whole change', async () => {
  await expect(authService.updateNickname('me', 'bad name')).resolves.toEqual({ success: false, error: i18n.t('safety.denied.content_rejected', { ns: 'messaging' }) })
  expect(updateUser).not.toHaveBeenCalled()
})
