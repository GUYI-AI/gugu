import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamMemberCommandDialog, TeamMemberMenu } from '@/features/team/TeamMembers'
import { createTeamApi, type TeamTransport } from '@/features/team/api'
import type { TeamMember } from '@/features/team/types'
import { mockTeamApi, teamInvitationFixture, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/features/team/team.css'

let harness: ReturnType<typeof createReactHarness>
const prefix = 'gugu:team-invite:v1:team-ming:team-person-lin:'
const seat: TeamMember = { id: 'member-pending', identity_id: null, name: 'pending', email: 'pending@example.test', role: 'member', state: 'invited', revision: 2 }
beforeEach(async () => {
  await page.viewport(1440, 960); await i18n.changeLanguage('zh-CN')
  document.documentElement.setAttribute('data-theme', 'light')
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
})
afterEach(() => { harness?.cleanup(); queryClient.clear() })
async function mount(transport: TeamTransport, node: (onSaved: () => Promise<void>) => React.ReactNode) {
  const api = createTeamApi(transport), onSaved = vi.fn(async () => {})
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi('superadmin', { resendInvitation: api.resendInvitation, revokeInvitation: api.revokeInvitation })
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>{node(onSaved)}</TeamAccessGate></TeamProvider>, { auth: teamUser })
  return onSaved
}
const command = (action: 'resend' | 'revoke') => (onSaved: () => Promise<void>) =>
  <TeamMemberCommandDialog member={seat} action={action} onClose={() => {}} onChanged={onSaved} />

it('offers resend and revoke on an invited seat, and nothing it cannot do', async () => {
  const onCommand = vi.fn()
  await mount(vi.fn<TeamTransport>(), () => <TeamMemberMenu member={seat} onCommand={onCommand} onChanged={async () => {}} onError={() => {}} />)
  await userEvent.click(page.getByRole('button', { name: '管理pending', exact: true }))
  await until('the seat menu is open', () => document.querySelectorAll('[role=menuitem]').length > 0)
  expect([...document.querySelectorAll('[role=menuitem]')].map(item => item.textContent)).toEqual(['重发邀请', '撤销邀请'])
  await userEvent.click(page.getByRole('menuitem', { name: '重发邀请' }))
  expect(onCommand).toHaveBeenCalledWith('resend')
})

it('resends from the menu at once and says the previous link no longer works', async () => {
  const transport = vi.fn<TeamTransport>().mockResolvedValue({ ok: true, data: teamInvitationFixture() })
  const onSaved = await mount(transport, command('resend'))
  await until('the resend receipt is shown', () => document.querySelector('.gg-team-dialog [role=status]')?.textContent === '邮件服务器已接收，请向成员确认是否收到。')
  expect(transport).toHaveBeenCalledOnce()
  expect(transport.mock.calls[0][0]).toMatchObject({ action: 'resend_invitation', body: { member_id: seat.id, expected_revision: seat.revision } })
  expect(document.querySelector('.gg-team-dialog')?.textContent).toContain('之前的邀请链接已失效。')
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent)).toEqual(['关闭', '复制邀请链接'])
  expect(onSaved).toHaveBeenCalled()
  expect(Object.keys(localStorage).some(key => key.startsWith(prefix))).toBe(false)
})

it('keeps an unknown resend to repeat with the same key, never a second resend', async () => {
  const transport = vi.fn<TeamTransport>().mockRejectedValueOnce(new Error('synthetic response loss'))
    .mockResolvedValue({ ok: true, data: teamInvitationFixture() })
  await mount(transport, command('resend'))
  await until('the unknown outcome is shown', () => document.body.textContent?.includes('邀请结果待确认') === true)
  harness.cleanup(); await mount(transport, command('resend'))
  expect(transport).toHaveBeenCalledOnce()
  await userEvent.click(page.getByRole('button', { name: '继续原邀请', exact: true }))
  await until('the original resend settled', () => document.body.textContent?.includes('之前的邀请链接已失效') === true)
  expect(transport.mock.calls[1][0]).toEqual(transport.mock.calls[0][0])
})

it('refuses a resend while the email is being sent, with a reason', async () => {
  await mount(vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status: 409, error: { code: 'invitation_sending' }, data: {
    operation_id: null, invitation_created: false, delivery: { operation_id: null, state: 'pending', reason_code: 'invitation_sending' } } }), command('resend'))
  await until('the reason is shown', () => document.querySelector('[role=alert]')?.textContent === '邀请邮件正在发送，请稍后再重发。')
  await expect.element(page.getByRole('button', { name: '重发邀请', exact: true })).toBeEnabled()
})

it('revokes after a confirmation like disabling a member', async () => {
  const transport = vi.fn<TeamTransport>().mockResolvedValue({ ok: true, data: { state: 'revoked', membership: { id: seat.id, state: 'revoked', revision: 3 } } })
  const onSaved = await mount(transport, command('revoke'))
  expect(document.querySelector('.gg-team-dialog')?.textContent).toContain('撤销后，发给 pending@example.test 的邀请链接立即失效，之后仍可重新邀请这个邮箱。')
  expect(transport).not.toHaveBeenCalled()
  await userEvent.click(page.getByRole('button', { name: '撤销邀请', exact: true }))
  await until('the revocation is shown', () => document.querySelector('.gg-team-dialog [role=status]')?.textContent === '邀请已撤销。')
  expect(transport.mock.calls[0][0]).toMatchObject({ action: 'revoke_invitation', body: { member_id: seat.id, expected_revision: seat.revision } })
  expect(onSaved).toHaveBeenCalled()
})

it.each([
  ['invitation_used', 409, '成员已加入，无法撤销邀请。'],
  // A backend without the action refuses the request; the dialog says so instead of staying silent.
  ['invalid_request', 400, '操作未完成，请重试。'],
])('shows why a revoke was refused (%s)', async (code, status, copy) => {
  await mount(vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status, error: { code } }), command('revoke'))
  await userEvent.click(page.getByRole('button', { name: '撤销邀请', exact: true }))
  await until('the refusal is shown', () => (document.querySelector('[role=alert]')?.textContent ?? '') !== '')
  expect(document.querySelector('[role=alert]')?.textContent).toBe(copy)
  // A seat that joined meanwhile cannot be revoked by retrying; any other refusal can be retried.
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent))
    .toEqual(code === 'invitation_used' ? ['关闭'] : ['取消', '撤销邀请'])
})
