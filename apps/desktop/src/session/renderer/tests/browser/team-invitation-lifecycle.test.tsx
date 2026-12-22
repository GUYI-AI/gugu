import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamMemberCommandDialog, TeamMemberMenu } from '@/features/team/TeamMembers'
import { createTeamApi, type TeamTransport } from '@/session/shared/team/api'
import type { TeamMember } from '@/session/shared/team/types'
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
async function mount(transport: TeamTransport, node: (onSaved: () => Promise<void>) => React.ReactNode, role: 'superadmin' | 'member' = 'superadmin') {
  const api = createTeamApi(transport), onSaved = vi.fn(async () => {})
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi(role, { resendInvitation: api.resendInvitation, revokeInvitation: api.revokeInvitation })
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

it('shows no menu on an invited seat to a member who cannot manage it', async () => {
  await mount(vi.fn<TeamTransport>(), () => <div data-testid="row"><TeamMemberMenu member={seat} onCommand={() => {}} onChanged={async () => {}} onError={() => {}} /></div>, 'member')
  await until('the row rendered', () => !!document.querySelector('[data-testid=row]'))
  expect(document.querySelector('[data-testid=row] button')).toBeNull()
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

it('says a resend refused by the mail limits sent nothing and left the earlier link working', async () => {
  // The receipt the team-accounts function answers when the recipient cooldown refuses the new mail.
  const transport = vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status: 429, error: { code: 'rate_limited' }, data: {
    invitation_id: 'invitation-next', operation_id: 'operation-next', invitation_created: true,
    delivery: { operation_id: 'delivery-next', state: 'pending', reason_code: 'rate_limited' } } })
  await mount(transport, command('resend'))
  await until('the refusal is shown', () => document.querySelector('.gg-team-dialog [role=status]')?.textContent === '邮件发送过于频繁，这次没有发出新邮件。请稍后再重发。')
  const text = document.querySelector('.gg-team-dialog')?.textContent
  expect(text).toContain('之前发出的邀请链接仍然有效。')
  expect(text).not.toContain('已失效')
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent)).toEqual(['关闭'])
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

it('answers a resend the backend refused without a receipt as refused, and sends a new one next time', async () => {
  const transport = vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status: 400, error: { code: 'invalid_request' } })
  await mount(transport, command('resend'))
  await until('the refusal is shown', () => document.querySelector('[role=alert]')?.textContent === '操作未完成，请重试。')
  expect(document.querySelector('.gg-team-dialog')?.textContent).not.toContain('邀请结果待确认')
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent)).toEqual(['关闭', '重发邀请'])
  expect(Object.keys(localStorage).some(key => key.startsWith(prefix))).toBe(false)
  harness.cleanup(); await mount(transport, command('resend'))
  await until('the reopened resend was sent again', () => transport.mock.calls.length === 2)
  expect(transport.mock.calls[1][0].body?.idempotency_key).not.toBe(transport.mock.calls[0][0].body?.idempotency_key)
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

it('answers a seat that joined meanwhile with that result alone, and Close', async () => {
  await mount(vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status: 409, error: { code: 'invitation_used' } }), command('revoke'))
  await userEvent.click(page.getByRole('button', { name: '撤销邀请', exact: true }))
  await until('the result is shown', () => document.querySelector('.gg-team-dialog [role=status]')?.textContent === '成员已加入，无法撤销邀请。')
  expect(document.querySelector('.gg-team-dialog')?.textContent).not.toContain('撤销后')
  expect(document.querySelector('[role=alert]')).toBeNull()
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent)).toEqual(['关闭'])
})

it('shows a backend without the action as a refusal, never silently, and lets it be retried', async () => {
  await mount(vi.fn<TeamTransport>().mockResolvedValue({ ok: false, status: 400, error: { code: 'invalid_request' } }), command('revoke'))
  await userEvent.click(page.getByRole('button', { name: '撤销邀请', exact: true }))
  await until('the refusal is shown', () => document.querySelector('[role=alert]')?.textContent === '操作未完成，请重试。')
  expect([...document.querySelectorAll('.gg-team-dialog-actions button')].map(button => button.textContent)).toEqual(['取消', '撤销邀请'])
})
