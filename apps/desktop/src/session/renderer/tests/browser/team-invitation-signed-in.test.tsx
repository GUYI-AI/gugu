// Accounts in their own processes keep several signed in (account-process/page-sign-ins.ts): an invitation opened while an
// account is signed in is accepted right there — the team's sign-in pane in the dialog — and nothing signs the account
// shown out first (❌ the 「切换账号」 that logs out).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TeamApiProvider } from '@/features/team/context'
import { TeamInvitationHandoff } from '@/features/team/TeamInvitationHandoff'
import { teamInvitation } from '@/features/team/invitation'
import { mockTeamApi } from '../../../../../../../tests/fixtures/teamEdition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'

const auth = vi.hoisted(() => ({ accept: vi.fn(async () => {}), logout: vi.fn() }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { beginInteractiveLogin: () => 7, acceptInteractiveSession: auth.accept,
  getSnapshot: () => ({ status: 'authenticated', session: null }) } }))
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, openPageSignIn: async () => null } }
})
vi.mock('@/features/team/invitation', async () => {
  const { createTeamInvitationInbox } = await import('@/features/team/invitation-state')
  return { teamInvitation: createTeamInvitationInbox(() => () => {}) }
})
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await i18n.changeLanguage('zh-CN'); await page.viewport(1100, 900)
  auth.accept.mockClear(); teamInvitation.clear()
  expect(teamInvitation.receive(`gugu-dev://team/invite?region=cn#invitation_token=${'a'.repeat(64)}`)).toBe(true)
})
afterEach(() => { harness?.cleanup(); teamInvitation.clear() })

it('accepts the invitation in the dialog while signed in, signing no one out', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['team_org']) })
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamApiProvider api={mockTeamApi()}><TeamInvitationHandoff /></TeamApiProvider>, { auth: null })
  await until('the invited team is shown in the dialog', () => document.body.textContent?.includes('明川研究院') === true)
  expect(page.getByRole('button', { name: '切换账号', exact: true }).query()).toBeNull()
  await userEvent.fill(page.getByRole('textbox', { name: '邮箱', exact: true }), 'lin@example.test')
  await userEvent.click(page.getByRole('button', { name: '继续', exact: true }))
  await until('email proof is requested', () => !!document.querySelector('input[autocomplete=one-time-code]'))
  await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456')
  await userEvent.click(page.getByRole('button', { name: '加入团队', exact: true }))
  await until('the team sign-in is accepted', () => auth.accept.mock.calls.length === 1)
})
