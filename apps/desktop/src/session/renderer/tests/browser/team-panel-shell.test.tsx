import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamPanel, TeamPanelHost } from '@/features/team/TeamPanel'
import { TeamPage } from '@/features/team/TeamPage'
import { openTeamPage } from '@/features/team/navigation'
import { SettingsPanel } from '@/components/SettingsPanel'
import { TeamApiError } from '@/features/team/errors'
import type { TeamApi, TeamRole, TeamDirectoryUsageMember, TeamMember } from '@/features/team/types'
import { mockTeamApi, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/lib/stores/app-state'

let harness: ReturnType<typeof createReactHarness>
const click = (name: string) => userEvent.click(page.getByRole('button', { name, exact: true }))
const rows = () => document.querySelectorAll('.gg-team-table .gg-team-member')
beforeEach(async () => {
  await page.viewport(1440, 900); document.documentElement.dataset.theme = 'light'; await i18n.changeLanguage('zh-CN')
  for (const key of Object.keys(localStorage)) if (key.startsWith('gugu:team-invite:') || key.startsWith('gugu:team-disable:')) localStorage.removeItem(key)
})
afterEach(() => { harness?.cleanup(); queryClient.clear() })
async function mount(api = mockTeamApi('superadmin'), node = <TeamPanel onClose={() => {}} />) {
  harness = createReactHarness(); teamApiDouble.current = api
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>{node}</TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the verified panel is ready', () => rows().length > 0)
  await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)))
}
async function pagedApi(count: number) {
  const base = mockTeamApi('superadmin'), first = await base.directorySummary()
  const people: TeamDirectoryUsageMember[] = Array.from({ length: count }, (_, index) => ({ ...first.members[0],
    id: `membership-${index}`, identity_id: `person-${index}`, name: `成员 ${index}`, email: `member-${index}@example.test` }))
  const directorySummary = vi.fn(async (input: Parameters<TeamApi['directorySummary']>[0]) => {
    const matches = people.filter(person => !input?.query || person.name.includes(input.query))
    const start = input?.cursor ? matches.findIndex(person => person.id === input.cursor) + 1 : 0
    const members = matches.slice(start, start + (input?.limit ?? 50))
    return { ...first, members, total_count: people.length, matching_count: matches.length,
      next_cursor: start + members.length < matches.length ? members.at(-1)!.id : null }
  })
  return { ...base, directorySummary }
}

it.each(['superadmin', 'admin', 'member'] as TeamRole[])('shows only the three real destinations and enforces %s permissions', async role => {
  const base = mockTeamApi(role), members = vi.fn(base.members), topupOrders = vi.fn(base.topupOrders)
  await mount({ ...base, members, topupOrders })
  expect([...document.querySelectorAll('.gg-team-nav button')].map(button => button.textContent)).toEqual(['成员', '积分与用量', '我的用量'])
  expect(document.querySelector('.gg-team-nav [aria-current=page]')?.textContent).toBe('成员')
  if (role === 'member') {
    expect(document.querySelector('.gg-team-page')?.textContent).not.toContain('@example.test')
    expect(document.querySelector('.gg-team-page [role=checkbox]')).toBeNull()
    expect(page.getByRole('button', { name: '管理许澄' }).query()).toBeNull()
    expect(members).not.toHaveBeenCalled()
  } else {
    expect(document.querySelectorAll('.gg-team-toolbar [role=tab]')).toHaveLength(3)
    expect(document.querySelector('.gg-team-page')?.textContent).toContain('lin@example.test')
    await userEvent.click(page.getByRole('tab', { name: /^待加入/ }))
    await expect.element(page.getByRole('textbox', { name: '成员邮箱' })).toBeVisible()
    await userEvent.click(page.getByRole('tab', { name: /^在职/ }))
  }
  await click('积分与用量')
  await until('the permitted balance loads', () => document.querySelector('.gg-team-balance')?.textContent?.includes('1,236') === true)
  if (role === 'member') {
    expect(page.getByRole('button', { name: '充值', exact: true }).query()).toBeNull()
    expect(topupOrders).not.toHaveBeenCalled()
  } else {
    await expect.element(page.getByRole('button', { name: '充值', exact: true })).toBeVisible()
    await until('recent paid orders load', () => document.querySelectorAll('.gg-team-line').length === 3)
  }
  await click('我的用量')
  await until('own usage loads', () => document.querySelector('[data-testid=team-usage-month-left]')?.textContent?.includes('74') === true)
  expect(document.querySelector('[data-testid=team-usage-records]')?.textContent).toContain('模型调用')
})

it('keeps all tabs equal, headers and pagination fixed, and the last column inside a 1000×700 window', async () => {
  await page.viewport(1000, 700); await mount(await pagedApi(25))
  const tabs = [...document.querySelectorAll('.gg-team-toolbar [role=tab]')].map(item => item.getBoundingClientRect().width)
  expect(Math.max(...tabs) - Math.min(...tabs)).toBeLessThan(1)
  expect(getComputedStyle(document.querySelector('.gg-team-nav button span')!).display).toBe('none')
  const scroller = document.querySelector<HTMLElement>('.gg-team-table-scroll')!, footer = document.querySelector('.gg-team-pagination')!, toolbar = document.querySelector('.gg-team-toolbar')!
  const header = document.querySelector('.gg-team-table th')!
  const headerTop = header.getBoundingClientRect().top, footerTop = footer.getBoundingClientRect().top, tabsTop = toolbar.getBoundingClientRect().top
  scroller.scrollTop = 500
  expect(header.getBoundingClientRect().top).toBe(headerTop)
  expect(footer.getBoundingClientRect().top).toBe(footerTop); expect(toolbar.getBoundingClientRect().top).toBe(tabsTop)
  expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
  for (const element of [footer, document.querySelector('.gg-team-table th:last-child')!]) {
    const rect = element.getBoundingClientRect(); expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.right).toBeLessThanOrEqual(1000); expect(rect.bottom).toBeLessThanOrEqual(700)
  }
  scroller.scrollTop = 0
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/team-panel-1000x700.png' })
})

it('does not label loaded pending seats as a total, and walks only real cursors', async () => {
  const base = mockTeamApi('superadmin')
  const pending: TeamMember[] = Array.from({ length: 13 }, (_, index) => ({ id: `pending-${index}`, identity_id: null, name: `待加入 ${index}`, email: `pending-${index}@example.test`, role: 'member', state: 'invited', revision: 1 }))
  const members = vi.fn(async (input: Parameters<TeamApi['members']>[0]) => {
    if (input.state !== 'invited') return base.members(input)
    const start = input.cursor ? pending.findIndex(item => item.id === input.cursor) + 1 : 0, values = pending.slice(start, start + input.limit!)
    return { members: values, next_cursor: start + values.length < pending.length ? values.at(-1)!.id : null }
  })
  await mount({ ...base, members }); await userEvent.click(page.getByRole('tab', { name: /^待加入/ }))
  await until('pending cursor page loads', () => rows().length === 10)
  expect(page.getByRole('tab', { name: '待加入 10+' }).query()).not.toBeNull()
  expect(document.querySelector('.gg-team-pagination')?.textContent).not.toContain('共')
  await click('下一页'); await until('last pending cursor resolves', () => rows().length === 3)
  expect(document.querySelector('.gg-team-pagination')?.textContent).toContain('11–13，共 13 人')
  expect(members.mock.calls.some(([input]) => input.cursor === 'pending-9' && input.limit === 10)).toBe(true)
  const calls = members.mock.calls.length
  await click('上一页'); await until('the previous read is reused', () => rows().length === 10)
  expect(members).toHaveBeenCalledTimes(calls)
})

it('refuses an over-100 cross-page selection explicitly rather than truncating the command', async () => {
  const api = await pagedApi(110), setCaps = vi.fn(api.setCaps)
  await mount({ ...api, setCaps })
  for (let index = 0; index < 11; index++) {
    await until(`page ${index} loads`, () => rows()[0]?.textContent?.includes(`成员 ${index * 10}`) === true)
    await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
    if (index < 10) await click('下一页')
  }
  await click('设置成员上限')
  expect(document.querySelector('.gg-team-page [role=alert]')?.textContent).toBe('一次最多设置 100 人，请减少选择。')
  expect(setCaps).not.toHaveBeenCalled(); expect(document.querySelector('.gg-team-dialog')).toBeNull()
})

it('opens a keyboard member drawer and edits the exact cap in place without a second dialog', async () => {
  const base = mockTeamApi('admin'), setCaps = vi.fn(base.setCaps)
  await mount({ ...base, setCaps })
  const row = rows()[0] as HTMLElement; row.focus(); await userEvent.keyboard('{Enter}')
  await until('the drawer opens', () => document.querySelector('.gg-team-drawer') !== null)
  expect(document.querySelector('.gg-team-panel-heading button')).toBeNull()
  await userEvent.click(document.querySelector<HTMLButtonElement>('.gg-team-inline-cap button')!)
  await userEvent.fill(page.getByRole('textbox', { name: '上限积分' }), '150.25')
  expect(document.querySelector('.gg-team-dialog')).toBeNull()
  await click('保存'); await until('the exact cap is submitted', () => setCaps.mock.calls.length === 1)
  expect(setCaps.mock.calls[0][0]).toEqual([{ member_id: 'member-lin', cap_credits: '150.25', expected_revision: 17 }])
  await until('the drawer reads the saved value', () => document.querySelector('.gg-team-inline-cap')?.textContent?.includes('150.25') === true)
  await userEvent.keyboard('{Escape}'); await until('Escape closes only the drawer', () => document.querySelector('.gg-team-drawer') === null)
  expect(document.querySelector('[data-testid=team-panel]')).not.toBeNull()
})

it('routes usage events to the sole panel and clears it across account changes', async () => {
  const api = mockTeamApi('member'); harness = createReactHarness(); teamApiDouble.current = api
  const node = <TeamProvider user={teamUser}><TeamAccessGate><TeamPanelHost /></TeamAccessGate></TeamProvider>
  await renderWithAppProviders(harness, node, { auth: teamUser })
  await until('team context is ready', () => !document.querySelector('.gg-team-access-blocker'))
  await act(async () => openTeamPage('usage'))
  await until('usage destination opens', () => document.querySelector('[data-testid=team-usage]') !== null)
  expect(document.querySelector('[data-testid=settings-panel]')).toBeNull()
  const second = { ...teamUser, id: 'other-team-person', nickname: '另一个人' }
  const context = await api.context(), profile = await api.profile()
  teamApiDouble.current = mockTeamApi('member', {
    context: async () => ({ ...context, kind: 'team', member_identity_id: second.id, team_id: 'team-other', team_name: '另一个团队' } as Awaited<ReturnType<TeamApi['context']>>),
    profile: async () => ({ ...profile, team: { id: 'team-other', name: '另一个团队' }, membership: { ...profile.membership, identity_id: second.id } }),
  })
  await renderWithAppProviders(harness, <TeamProvider user={second}><TeamAccessGate><TeamPanelHost /></TeamAccessGate></TeamProvider>, { auth: second })
  await until('the prior panel closes', () => document.querySelector('[data-testid=team-panel]') === null)
  expect(document.body.textContent).not.toContain('明川研究院')
  teamApiDouble.current = api
  await renderWithAppProviders(harness, node, { auth: teamUser })
  await until('first account is ready again', () => !document.querySelector('.gg-team-access-blocker'))
  expect(document.querySelector('[data-testid=team-panel]')).toBeNull()
})

it('keeps shared menus, cap checkboxes and manual invitations working on the existing phone page', async () => {
  await page.viewport(390, 844)
  const base = mockTeamApi('admin'), setCaps = vi.fn(base.setCaps), invite = vi.fn(base.invite)
  harness = createReactHarness(); teamApiDouble.current = { ...base, setCaps, invite }
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><SettingsPanel mobile inline initialSection="team" pane="detail" /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the existing phone rows load', () => document.querySelectorAll('.gg-team-member').length === 3)
  expect(document.querySelector('.gg-team-nav')).toBeNull()
  await click('管理许澄')
  await userEvent.click(page.getByRole('menuitem', { name: '设置成员上限', exact: true }))
  expect(document.querySelector('.gg-team-dialog.gg-team-glass')).toBeNull()
  await userEvent.click(page.getByRole('checkbox', { name: '不设个人上限' }))
  await click('保存')
  await until('the shared cap command completes', () => setCaps.mock.calls.length === 1 && !document.querySelector('.gg-team-dialog'))
  expect(setCaps.mock.calls[0][0][0].cap_credits).toBeNull()
  await click('添加成员')
  expect(invite).not.toHaveBeenCalled()
  await userEvent.fill(page.getByRole('textbox', { name: '成员邮箱', exact: true }), 'phone-new@example.test')
  await click('发送邀请')
  await until('the manual phone invitation is sent', () => invite.mock.calls.length === 1)
  expect(invite.mock.calls[0][0]).toBe('phone-new@example.test')
})

it('removes the desktop settings team destination while retaining the account page', async () => {
  await mount(mockTeamApi('member'))
  harness.cleanup(); harness = createReactHarness(); teamApiDouble.current = mockTeamApi('member')
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><SettingsPanel inline initialSection="team" /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('unsupported desktop setting resolves to account', () => document.querySelector('[data-settings-section=account]') !== null)
  expect(document.querySelector('[data-settings-section=team]')).toBeNull()
  expect(document.querySelector('.gg-settings-nav [data-section=team]')).toBeNull()
})

it('shows a real read failure, never an empty team', async () => {
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi('admin', { directorySummary: async () => { throw new TeamApiError('forbidden') } })
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the read failure is visible', () => !!document.querySelector('.gg-team-state[role=alert]'))
  expect(document.body.textContent).not.toContain(i18n.t('team:noMembers'))
})

it.each(['light', 'dark'])('captures the three approved pages with fixture data in %s', async theme => {
  document.documentElement.dataset.theme = theme; await mount()
  for (const [key, label] of [['members', '成员'], ['credits', '积分与用量'], ['usage', '我的用量']] as const) {
    await click(label)
    await until(`${key} read resolves`, () => key === 'usage' ? !!document.querySelector('[data-testid=team-usage-month]') : rows().length > 0)
    if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: `__screenshots__/team-panel-${key}-${theme}.png` })
  }
})
