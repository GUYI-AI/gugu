import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { AuthContext } from '@/store/auth'
import { TeamApiProvider, TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamPage } from '@/features/team/TeamPage'
import { TeamUsageCredits } from '@/features/team/TeamUsageCredits'
import { SettingsPanel } from '@/components/SettingsPanel'
import { TeamAuthPane } from '@/features/team/TeamAuthPane'
import { TeamAccountMembership, TeamAccountMethods } from '@/features/team/TeamAccount'
import { TeamApiError } from '@/session/shared/team/errors'
import type { TeamApi, TeamRole, TeamDirectoryUsageMember } from '@/session/shared/team/types'
import { mockTeamApi, teamProfile, teamSignIn, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/features/team/team.css'
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state'

const auth = vi.hoisted(() => ({ accept: vi.fn(async () => undefined), begin: vi.fn(() => 41) }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { beginInteractiveLogin: auth.begin, acceptInteractiveSession: auth.accept } }))
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await page.viewport(1440, 960); document.documentElement.setAttribute('data-theme', 'light'); await i18n.changeLanguage('zh-CN'); auth.accept.mockClear(); auth.begin.mockClear()
  for (const key of Object.keys(localStorage)) if (key.startsWith('gugu:team-disable:v1:team-ming:team-person-lin:')) localStorage.removeItem(key)
})
afterEach(() => { harness?.cleanup(); queryClient.clear() })
const click = (name: string) => userEvent.click(page.getByRole('button', { name, exact: true }))
const rightClickMember = (name: string) => userEvent.click(page.getByRole('row').filter({ hasText: name }), { button: 'right' })
const clickItem = (name: string) => userEvent.click(page.getByRole('menuitem', { name, exact: true }))
async function capture(name: string) {
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: `__screenshots__/team-desktop-${name}.png` })
}
async function mountTeam(role: TeamRole, api: TeamApi, node = <TeamPage />) {
  harness = createReactHarness(); harness.container.style.cssText = 'height:900px;width:1300px;display:flex'
  teamApiDouble.current = api
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>{node}</TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the verified team product is ready', () => !harness.container.querySelector('.gg-team-access-blocker') && Boolean(harness.container.textContent?.trim()))
}

it('shows Gugu IDs and searches names or exact IDs while omitting emails and management for ordinary members', async () => {
  const base = mockTeamApi('member'), roster = vi.fn(base.roster)
  const summary = vi.fn(), setCaps = vi.fn(), topupOrders = vi.fn()
  await mountTeam('member', { ...base, roster, summary, setCaps, topupOrders })
  await until('the permitted member rows load', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  expect(harness.container.querySelector('.gg-team-nav')).toBeNull()
  expect(harness.container.textContent).not.toContain('成员账户管理')
  expect(harness.container.textContent).not.toContain('添加成员')
  expect(harness.container.textContent).not.toContain('充值')
  expect(harness.container.textContent).not.toContain('xu@example.test')
  await capture('member-identities')
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索名字或咕咕号' }), '许澄')
  await until('name search reaches the complete permitted directory', () => harness.container.querySelectorAll('.gg-team-member').length === 1)
  expect(roster.mock.calls.at(-1)?.[0].filter.query).toBe('许澄')
  expect(harness.container.textContent).toContain('许澄')
  expect(harness.container.textContent).toContain('咕咕号 635814')
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索名字或咕咕号' }), '635813')
  await until('exact Gugu ID finds the permitted peer', () => Boolean(harness.container.textContent?.includes('周宁')) && !harness.container.textContent?.includes('许澄'))
  expect(harness.container.textContent).toContain('咕咕号 635813')
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索名字或咕咕号' }), 'xu@example.test')
  await until('email-only queries do not discover members', () => harness.container.querySelectorAll('.gg-team-member').length === 0)
  expect(harness.container.textContent).not.toContain('共享资源')
  expect(harness.container.textContent).not.toContain('本周期')
  expect(harness.container.textContent).not.toContain('·')
  expect(summary).not.toHaveBeenCalled(); expect(setCaps).not.toHaveBeenCalled(); expect(topupOrders).not.toHaveBeenCalled()
  await capture('member-settings')
})

it('preserves the mobile Settings team page and redirects its old subscription destination', async () => {
  await mountTeam('member', mockTeamApi('member'), <SettingsPanel mobile inline initialSection="subscriptions" pane="detail" />)
  await until('settings resolves the team destination', () => harness.container.querySelector('[data-section=organization]') !== null)
  await userEvent.click(page.getByRole('button', { name: '其他页', exact: true })); await userEvent.click(page.getByRole('button', { name: '成员', exact: true }))
  await until('the members load', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  expect(harness.container.querySelector('[data-settings-section="team"]')).not.toBeNull()
  expect(harness.container.querySelector('[data-settings-section=team]')).not.toBeNull()
  expect(page.getByRole('button', { name: '订阅', exact: true }).elements()).toHaveLength(0)
  expect(harness.container.textContent).toContain('移动小队，3 个智能体')
  expect(harness.container.textContent).not.toContain('zhou@example.test')
  expect(harness.container.querySelector('.gg-team-member-usage')).toBeNull()
  await capture('settings-member')
})

it('loads and searches a 128-person team through exact roster pages while keeping tabs and pagination fixed', async () => {
  const base = mockTeamApi('admin'), first = await base.directorySummary()
  const people: TeamDirectoryUsageMember[] = Array.from({ length: 128 }, (_, index) => ({ ...(first.members[0] as TeamDirectoryUsageMember),
    id: `membership-${index}`, identity_id: `person-${index}`, name: `成员 ${index}`, email: `member-${index}@example.test` }))
  const roster = vi.fn<TeamApi['roster']>(async input => {
    const query = input.filter.query?.toLowerCase(), matched = people.filter(person => !query || person.name.includes(query) || person.email?.includes(query))
    const start = (input.page - 1) * input.pageSize, original = await base.roster(input)
    const rows = matched.slice(start, start + input.pageSize).map(person => ({ ...person, state: 'active' as const, unit_ids: [],
      agents: { agent_count: 1, working: 0, waiting: 0, idle: 1 } }))
    return { ...original, tab_counts: { ...original.tab_counts, active: 128 }, total_count: matched.length, rows,
      has_next: start + rows.length < matched.length }
  })
  const memberUsageBatch: TeamApi['memberUsageBatch'] = async ids => ({
    team_id: first.team_id, members: ids.map(member_id => {
      const member = people.find(person => person.id === member_id)!
      return { member_id, used_credits: member.used_credits, cap_credits: member.cap_credits, cap_revision: member.cap_revision, scope: first.scope }
    }),
  })
  await mountTeam('admin', { ...base, roster, memberUsageBatch })
  await until('the first bounded page loads', () => harness.container.querySelectorAll('.gg-team-member').length === 10)
  const list = harness.container.querySelector<HTMLDivElement>('.gg-team-table-scroll')!
  const heading = harness.container.querySelector('.gg-team-toolbar')!
  const before = heading.getBoundingClientRect().top
  list.scrollTop = list.scrollHeight
  list.dispatchEvent(new Event('scroll'))
  expect(harness.container.querySelectorAll('.gg-team-member')).toHaveLength(10)
  await click('下一页')
  await until('the next roster page replaces the first', () => harness.container.querySelector('.gg-team-member')?.textContent?.includes('成员 10') === true)
  expect(harness.container.querySelectorAll('.gg-team-member')).toHaveLength(10)
  expect(harness.container.querySelector('.gg-team-pagination')?.textContent).toContain('11–20，共 128 人')
  expect(heading.getBoundingClientRect().top).toBe(before)
  expect(roster.mock.calls.some(([input]) => input.page === 2 && input.pageSize === 10)).toBe(true)
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索名字、咕咕号或邮箱' }), 'member-127@')
  await until('search reaches the member beyond loaded pages', () => harness.container.querySelectorAll('.gg-team-member').length === 1)
  expect(harness.container.textContent).toContain('成员 127')
  expect(harness.container.textContent).toContain('member-127@example.test')
  expect(harness.container.querySelector('.gg-team-nav')).toBeNull()
})

it('blocks a restored team context for another principal before loading any product data', async () => {
  const api = mockTeamApi(), directorySummary = vi.fn(api.directorySummary)
  harness = createReactHarness()
  teamApiDouble.current = { ...api, directorySummary, context: async () => ({ ...await api.context(), member_identity_id: 'another-principal' }) }
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}>
    <TeamAccessGate><TeamPage /></TeamAccessGate>
  </TeamProvider>, { auth: teamUser })
  await until('the restored identity mismatch is blocked', () => !!harness.container.querySelector('.gg-team-access-blocker[role="alert"]'))
  expect(harness.container.querySelector('[data-testid="team-page"]')).toBeNull()
  expect(directorySummary).not.toHaveBeenCalled()
})

it('shows the team and role above the real account email as separate elements', async () => {
  await mountTeam('admin', mockTeamApi('admin'), <div><TeamAccountMembership /><TeamAccountMethods /></div>)
  expect(harness.container.querySelector('.gg-team-account-role')?.textContent).toBe('管理员')
  expect(harness.container.textContent).toContain('明川研究院')
  expect(harness.container.textContent).toContain('lin@example.test')
  expect(harness.container.textContent).not.toContain('·')
  await capture('account-team-row')
})

it('projects verified display details once and preserves a later saved self edit', async () => {
  const api = mockTeamApi(), logout = vi.fn(async () => ({ success: true }))
  function StatefulAccount() {
    const [user, setUser] = useState({ ...teamUser, email: 'internal-routing@example.test' })
    const updateUser = (_userId: string, fields: Partial<typeof user>) => setUser(current => ({ ...current, ...fields }))
    return <AuthContext.Provider value={{ user, updateUser, logout, loading: false, status: 'authenticated' }}>
      <TeamProvider user={user}><TeamAccessGate>
        <output data-testid="display-profile">{user.nickname} {user.email} {user.bio}</output>
        <button onClick={() => updateUser(user.id, { nickname: '林晓的新名称', bio: '新的简介' })}>保存个人资料</button>
      </TeamAccessGate></TeamProvider>
    </AuthContext.Provider>
  }
  harness = createReactHarness(); teamApiDouble.current = api
  // The replica's account is the signed-in team member, as in the product.
  await renderWithAppProviders(harness, <StatefulAccount />, { auth: teamUser })
  await until('the verified visible email replaces the internal routing email', () => harness.container.querySelector('output')?.textContent?.includes('lin@example.test') === true)
  expect(harness.container.textContent).not.toContain('internal-routing@example.test')
  await click('保存个人资料')
  await until('the saved name remains after the account render', () => harness.container.querySelector('output')?.textContent?.includes('林晓的新名称') === true)
  expect(harness.container.querySelector('output')?.textContent).toContain('新的简介')
})

it('edits an exact decimal monthly cap using cap_revision rather than membership revision', async () => {
  const api = mockTeamApi('admin'), setCaps = vi.fn(api.setCaps)
  await mountTeam('admin', { ...api, setCaps })
  await until('the current member credit rows load', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  await rightClickMember('林晓')
  await clickItem('设置成员上限')
  await capture('admin-credits')
  await userEvent.fill(page.getByRole('textbox', { name: '上限积分' }), '150.25')
  await capture('monthly-cap')
  await click('保存')
  await until('the cap command is sent', () => setCaps.mock.calls.length === 1)
  expect(setCaps.mock.calls[0][0]).toEqual([{ member_id: 'member-lin', cap_credits: '150.25', expected_revision: 17 }])
  expect(setCaps.mock.calls[0][0][0].expected_revision).not.toBe(93)
  await until('the saved cap is read back', () => harness.container.querySelector('.gg-team-member')?.textContent?.includes('150.25') === true)
})

it('shows the team pool with its latest three top-ups and the rest one click away', async () => {
  await mountTeam('superadmin', mockTeamApi('superadmin'), <TeamPage section="credits" />)
  await until('the latest top-ups load', () => harness.container.querySelectorAll('.gg-team-recent-topups .gg-team-line').length === 3)
  const card = harness.container.querySelector('.gg-team-lines')!.textContent
  expect(card).toContain('500 积分'); expect(card).toMatch(/[¥￥]475/); expect(card).toContain('已退款')
  await capture('admin-page')
  await click('充值记录')
  await until('the history dialog reads every top-up', () => document.querySelectorAll('[role=dialog] .gg-team-line').length === 4)
})

it('shows a member their month against their cap and what used it, in the usage page parts', async () => {
  await mountTeam('member', mockTeamApi('member'), <TeamUsageCredits />)
  await until('the month reads', () => Boolean(harness.container.querySelector('[data-testid=team-usage-month]')))
  const strip = (key: string) => harness.container.querySelector(`[data-testid=team-usage-month-${key}]`)?.textContent
  expect(strip('used')).toContain('126')
  expect(strip('cap')).toContain('200')
  expect(strip('left')).toContain('74')
  expect(harness.container.querySelector('[data-testid=team-usage-records]')?.textContent).toContain('模型调用')
  await capture('usage')
})

it('keeps one page of usage records on screen and walks the cursor both ways', async () => {
  const base = mockTeamApi('member'), myUsage: TeamApi['myUsage'] = async input => {
    const start = Number(input?.cursor ?? 0), end = Math.min(120, start + input!.limit!), usage = await base.myUsage(input)
    return { ...usage, records: Array.from({ length: end - start }, (_, i) => ({ ...usage.records[0]!, id: `record-${start + i}`, label: `记录 ${start + i}` })),
      next_cursor: end < 120 ? String(end) : null }
  }
  await mountTeam('member', { ...base, myUsage }, <TeamUsageCredits />)
  const records = () => [...harness.container.querySelectorAll('[data-testid=team-usage-records] tbody .na-type')].map(cell => cell.textContent)
  const shows = (count: number, first: number) => () => records().length === count && records()[0] === `记录 ${first}`
  await until('the first page reads', shows(50, 0))
  await click('下一页'); await until('the second page replaces it', shows(50, 50))
  await click('下一页'); await until('the last page is the rest', shows(20, 100))
  await expect.element(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled()
  await click('上一页'); await until('back one page', shows(50, 50))
})

it('invites a new member from the Active tab', async () => {
  const api = mockTeamApi('superadmin'), invite = vi.fn(api.invite)
  await mountTeam('superadmin', { ...api, invite })
  await until('the members load', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  await click('添加成员')
  await userEvent.fill(page.getByRole('textbox', { name: '成员邮箱' }), 'new@example.test')
  expect(invite).not.toHaveBeenCalled()
  await click('发送邀请')
  await until('the invitation is sent', () => invite.mock.calls.length === 1)
  expect(invite.mock.calls[0][0]).toBe('new@example.test')
})

it('sets an optional cap for a selected batch with one command', async () => {
  const api = mockTeamApi('superadmin'), setCaps = vi.fn(api.setCaps)
  await mountTeam('superadmin', { ...api, setCaps })
  await until('the member selection loads', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
  await click('设置成员上限'); await userEvent.click(page.getByRole('checkbox', { name: '不设个人上限' })); await click('保存')
  await until('the atomic batch is submitted', () => setCaps.mock.calls.length === 1)
  expect(setCaps.mock.calls[0][0]).toHaveLength(3)
  expect(setCaps.mock.calls[0][0].every(row => row.cap_credits === null)).toBe(true)
})

it('keeps disablement pending until effective revocation is read back', async () => {
  const api = mockTeamApi('superadmin'), revocationResult = vi.fn(api.revocationResult)
    .mockResolvedValueOnce({ state: 'revoking', operation_id: 'revocation-fixture' })
  await mountTeam('superadmin', { ...api, revocationResult })
  await until('the member actions load', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  await rightClickMember('许澄')
  await clickItem('停用并交接'); await click('停用并交接')
  await until('the pending result is visible', () => document.body.textContent?.includes('正在确认停用结果') === true)
  expect(document.body.textContent).not.toContain('已停用，交接已完成。')
  await click('重试')
  await until('effective revocation completes', () => document.body.textContent?.includes('已停用，交接已完成。') === true)
  expect(revocationResult).toHaveBeenCalledTimes(2)
  expect(revocationResult).toHaveBeenLastCalledWith('revocation-fixture')
})

it('replays the original disable request after a lost response and a component restart', async () => {
  const api = mockTeamApi('superadmin'), disable = vi.fn(api.disable)
    .mockImplementationOnce(async (...args) => { await api.disable(...args); throw new TypeError('Synthetic lost response') })
  await mountTeam('superadmin', { ...api, disable })
  await until('the active member loads', () => harness.container.querySelectorAll('.gg-team-member').length === 3)
  await rightClickMember('许澄')
  await clickItem('停用并交接'); await click('停用并交接')
  await until('the lost response is reported', () => !!document.querySelector('[role="dialog"] [role="alert"]'))
  const original = disable.mock.calls[0]
  harness.cleanup()
  await mountTeam('superadmin', { ...api, disable })
  await userEvent.click(page.getByRole('tab', { name: /^已停用/ }))
  await until('the changed member is loaded after restart', () => harness.container.textContent?.includes('许澄') === true)
  await rightClickMember('许澄')
  expect(page.getByRole('menuitem', { name: '恢复' }).query()).toBeNull()
  await clickItem('查看停用进度')
  await capture('disable-recovery')
  await click('重试')
  await until('the original operation is verified', () => document.body.textContent?.includes('已停用，交接已完成。') === true)
  expect(disable.mock.calls[1]).toEqual(original)
  expect(original[2]).toBe(5)
})

it('allows only the current member to confirm a pending email change before signing out', async () => {
  const api = mockTeamApi(), confirmEmailChange = vi.fn(api.confirmEmailChange), logout = vi.fn(async () => ({ success: true }))
  teamApiDouble.current = { ...api, confirmEmailChange, profile: async () => ({ ...teamProfile(), pending_email_change: { challenge_id: 'change-fixture', new_email: 'new@example.test', expires_at: '2099-01-01T00:00:00Z' } }) }
  harness = createReactHarness()
  await renderWithAppProviders(harness, <AuthContext.Provider value={{ user: teamUser, loading: false, status: 'authenticated', updateUser: vi.fn(), logout }}>
    <TeamProvider user={teamUser}>
      <TeamAccessGate><TeamAccountMethods /></TeamAccessGate>
    </TeamProvider></AuthContext.Provider>, { auth: teamUser })
  await until('the pending member email is offered', () => harness.container.textContent?.includes('new@example.test') === true)
  await click('确认换邮箱'); await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456'); await click('确认换邮箱')
  await until('the actor confirms and signs out', () => logout.mock.calls.length === 1)
  expect(confirmEmailChange.mock.calls[0].slice(0, 2)).toEqual(['change-fixture', '123456'])
})

it('verifies email before creating a team and installs only the independent team session', async () => {
  const api = mockTeamApi(), create = vi.fn(api.create), verify = vi.fn(api.verify)
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamApiProvider api={{ ...api, create, verify }}><TeamAuthPane googleEnabled={false} onPersonal={vi.fn()} /></TeamApiProvider>, { auth: null })
  await userEvent.click(page.getByRole('button', { name: '创建团队' }))
  await userEvent.fill(page.getByRole('textbox', { name: '团队名称' }), '测试团队')
  await userEvent.fill(page.getByRole('textbox', { name: '管理员邮箱' }), 'admin@example.test')
  await capture('create-team')
  await click('验证邮箱并创建')
  await until('the email code step opens', () => document.body.textContent?.includes('验证码已发送') === true)
  expect(create).not.toHaveBeenCalled(); expect(auth.accept).not.toHaveBeenCalled()
  await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456'); await click('验证并创建')
  await until('only the independent session is accepted', () => auth.accept.mock.calls.length === 1)
  expect(verify).toHaveBeenCalledWith('challenge-fixture', '123456')
  expect(create.mock.calls[0].slice(0, 2)).toEqual(['测试团队', 'receipt-fixture'])
  expect(auth.accept).toHaveBeenCalledWith(41, teamSignIn('superadmin').session)
  expect(harness.container.textContent).not.toMatch(/赠送|手机号|会员套餐|·/)
})

it('accepts an invitation only after verifying the invited email while keeping its token out of visible inputs', async () => {
  const api = mockTeamApi(), challenge = vi.fn(api.challenge), acceptInvitation = vi.fn(api.acceptInvitation)
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamApiProvider api={{ ...api, challenge, acceptInvitation }}>
    <TeamAuthPane googleEnabled={false} onPersonal={vi.fn()} invitationLink={{ token: 'synthetic-invitation-secret', region: 'cn' }} />
  </TeamApiProvider>, { auth: null })
  await until('the safe invitation summary is shown', () => document.body.textContent?.includes('明川研究院') === true)
  expect(harness.container.textContent).not.toContain('synthetic-invitation-secret')
  expect([...harness.container.querySelectorAll('input')].some(input => input.value.includes('synthetic-invitation-secret'))).toBe(false)
  await userEvent.fill(page.getByRole('textbox', { name: '邮箱', exact: true }), 'lin@example.test')
  await click('继续')
  await until('invitation email verification is requested', () => !!harness.container.querySelector('input[autocomplete="one-time-code"]'))
  expect(challenge).toHaveBeenCalledWith({ email: 'lin@example.test', purpose: 'accept_invitation', invitation_token: 'synthetic-invitation-secret' })
  expect(acceptInvitation).not.toHaveBeenCalled()
  await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456'); await click('加入团队')
  await until('the invitation installs its independent team session', () => auth.accept.mock.calls.length === 1)
  expect(acceptInvitation.mock.calls[0].slice(0, 2)).toEqual(['synthetic-invitation-secret', 'receipt-fixture'])
  expect(auth.accept).toHaveBeenCalledWith(41, teamSignIn().session)
})

it.each([
  ['no_team_membership', '这个邮箱尚未加入任何团队。你可以创建团队，或请团队管理员邀请你加入。'],
  ['membership_disabled', '团队账号已停用，请联系管理员。'],
])('shows the verified sign-in refusal %s and offers creation only for an unassigned email', async (code, message) => {
  const api = mockTeamApi(), signIn = vi.fn(api.signIn).mockRejectedValue(new TeamApiError(code, 403))
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamApiProvider api={{ ...api, signIn }}><TeamAuthPane googleEnabled={false} onPersonal={vi.fn()} /></TeamApiProvider>, { auth: null })
  await userEvent.fill(page.getByRole('textbox', { name: '邮箱', exact: true }), 'lin@example.test')
  await click('继续')
  await until('the code field opens', () => !!harness.container.querySelector('input[autocomplete="one-time-code"]'))
  await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456')
  await click('验证并登录')
  await until('the refusal is shown', () => harness.container.querySelector('[role="alert"]')?.textContent === message)
  expect(signIn).toHaveBeenCalledWith('receipt-fixture')
  expect(auth.accept).not.toHaveBeenCalled()
  if (code === 'membership_disabled') {
    expect(harness.container.textContent).not.toContain('创建团队')
    return
  }
  expect(harness.container.querySelector('input[autocomplete="one-time-code"]')).toBeNull()
  await click('创建团队')
  await expect.element(page.getByRole('textbox', { name: '管理员邮箱' })).toHaveValue('lin@example.test')
  expect(harness.container.querySelector('[role="alert"]')).toBeNull()
})

it('keeps verified team choices in the same login form and reuses the verified receipt once', async () => {
  const api = mockTeamApi(), verify = vi.fn(api.verify), signIn = vi.fn(api.signIn).mockRejectedValueOnce(new TeamApiError('context_required', 409, undefined, undefined,
    Array.from({ length: 20 }, (_, index) => ({ team_id: index === 0 ? 'team-ming' : `team-${index}`, team_name: index === 0 ? '明川研究院' : `协作团队 ${index}`, role: 'member' as const, member_state: 'active' as const, region: 'cn' as const }))))
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamApiProvider api={{ ...api, signIn, verify }}><TeamAuthPane googleEnabled={false} onPersonal={vi.fn()} /></TeamApiProvider>, { auth: null })
  await userEvent.fill(page.getByRole('textbox', { name: '邮箱', exact: true }), 'lin@example.test'); await click('继续')
  await until('the verified-code field is available', () => !!harness.container.querySelector('input[autocomplete="one-time-code"]'))
  await userEvent.fill(page.getByRole('textbox', { name: '验证码' }), '123456'); await click('验证并登录')
  await until('verified team choices appear inline', () => !!document.querySelector('[role="group"][aria-label="选择团队"]'))
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索团队' }), '不存在的团队')
  await until('an unmatched search has an empty state', () => document.body.textContent?.includes('没有叫「不存在的团队」的团队') === true)
  await userEvent.fill(page.getByRole('searchbox', { name: '搜索团队' }), '明川')
  expect(signIn).toHaveBeenCalledOnce()
  await userEvent.click(page.getByRole('button', { name: /明川研究院.*成员/ }))
  await until('the chosen team session is accepted', () => auth.accept.mock.calls.length === 1)
  expect(verify).toHaveBeenCalledOnce(); expect(signIn).toHaveBeenLastCalledWith('receipt-fixture', 'team-ming')
})
