import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamPanel, TeamPanelHost } from '@/features/team/TeamPanel'
import { TeamPage } from '@/features/team/TeamPage'
import { openTeamPage } from '@/features/team/navigation'
import { SettingsPanel } from '@/components/SettingsPanel'
import { pressBack } from '@/components/ui/sheetStack'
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
    const members = matches.slice(start, start + (input?.limit ?? 50)).map(person => ({ ...person }))
    return { ...first, members, total_count: people.length, matching_count: matches.length,
      next_cursor: start + members.length < matches.length ? members.at(-1)!.id : null }
  })
  const setCaps = vi.fn<TeamApi['setCaps']>(async changes => ({ members: changes.map(change => {
    const person = people.find(item => item.id === change.member_id)!
    expect(change.expected_revision).toBe(person.cap_revision)
    person.cap_credits = change.cap_credits
    person.cap_revision++
    return { member_id: person.id, cap_credits: person.cap_credits, used_credits: person.used_credits, revision: person.cap_revision, stop_reason: null }
  }) }))
  return { ...base, directorySummary, setCaps }
}

it.each(['superadmin', 'admin', 'member'] as TeamRole[])('shows only permitted destinations and team credits for %s', async role => {
  const base = mockTeamApi(role), members = vi.fn(base.members), topupOrders = vi.fn(base.topupOrders)
  await mount({ ...base, members, topupOrders }, <TeamPanel initialSection={role === 'member' ? 'credits' : 'members'} onClose={() => {}} />)
  const admin = role !== 'member'
  expect([...document.querySelectorAll('.gg-team-nav button')].map(button => button.textContent)).toEqual(admin ? ['成员', '积分与用量', '我的用量'] : ['成员', '我的用量'])
  expect(document.querySelector('.gg-team-nav [aria-current=page]')?.textContent).toBe('成员')
  if (!admin) {
    expect(document.querySelector('.gg-team-page')?.textContent).not.toContain('@example.test')
    expect(document.querySelector('.gg-team-page [role=checkbox]')).toBeNull()
    expect(document.querySelector('.gg-team-usage-column')).toBeNull()
    expect(document.querySelector('.gg-team-member-usage')).toBeNull()
    expect(document.querySelector('.gg-team-toolbar [role=tablist]')).toBeNull()
    const toolbar = document.querySelector('.gg-team-toolbar')!.getBoundingClientRect()
    const search = document.querySelector('.gg-team-toolbar [data-slot=search-field]')!.getBoundingClientRect()
    expect(Math.abs(search.width - toolbar.width)).toBeLessThan(1)
    await userEvent.click(rows()[0])
    const drawer = document.querySelector('.gg-team-drawer')!
    expect(drawer.textContent).toContain('林晓')
    expect(drawer.textContent).not.toMatch(/本月已用|上限积分|126|200/)
    expect(document.querySelector('.gg-team-inline-cap')).toBeNull()
    expect(page.getByRole('button', { name: '充值', exact: true }).query()).toBeNull()
    expect(topupOrders).not.toHaveBeenCalled()
    expect(members).not.toHaveBeenCalled()
  } else {
    expect(document.querySelectorAll('.gg-team-toolbar [role=tab]')).toHaveLength(3)
    expect(document.querySelector('.gg-team-page')?.textContent).toContain('lin@example.test')
    expect(document.querySelector('.gg-team-usage-column')?.textContent).toBe('本月积分')
    expect(document.querySelector('.gg-team-member-usage')?.textContent).toContain('126 / 200')
    await userEvent.click(page.getByRole('tab', { name: /^待加入/ }))
    await expect.element(page.getByRole('textbox', { name: '成员邮箱' })).toBeVisible()
    await userEvent.click(page.getByRole('tab', { name: /^在职/ }))
    await click('积分与用量')
    await until('the permitted balance loads', () => document.querySelector('.gg-team-balance')?.textContent?.includes('1,236') === true)
    await expect.element(page.getByRole('button', { name: '充值', exact: true })).toBeVisible()
    await until('recent paid orders load', () => document.querySelectorAll('.gg-team-line').length === 3)
  }
  await click('我的用量')
  await until('own usage loads', () => document.querySelector('[data-testid=team-usage-month-left]')?.textContent?.includes('74') === true)
  expect(document.querySelector('[data-testid=team-usage-records]')?.textContent).toContain('模型调用')
  const grid = document.querySelector('.gg-team-usage-scroll .na-stats-grid')!
  const widths = [...grid.children].map(item => item.getBoundingClientRect().width)
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1)
  expect(Math.abs(widths.reduce((sum, width) => sum + width, 0) - grid.getBoundingClientRect().width)).toBeLessThan(1)
})

it('keeps desktop member commands on right-click only and removes actions from the credits table', async () => {
  const api = mockTeamApi('superadmin'), members = vi.fn(api.members)
  await mount({ ...api, members }, <TeamPanel initialSection="credits" onClose={() => {}} />)
  expect(document.querySelector('.gg-team-page [role=checkbox], .gg-team-bulk')).toBeNull()
  expect(page.getByRole('button', { name: /^管理/ }).query()).toBeNull()
  expect(members).not.toHaveBeenCalled()
  await userEvent.click(rows()[0], { button: 'right' })
  expect(page.getByRole('menu').query()).toBeNull()
  await userEvent.click(rows()[0])
  expect(document.querySelector('.gg-team-drawer .gg-team-inline-cap')).not.toBeNull()
  expect(document.querySelector('.gg-team-drawer')?.textContent).toContain('本月已用')
  await userEvent.keyboard('{Escape}')
  await click('成员')
  await until('the administrative member table appears', () => rows().length > 0)
  expect(page.getByRole('button', { name: /^管理/ }).query()).toBeNull()
  await userEvent.click(rows()[2], { button: 'right' })
  await expect.element(page.getByRole('menuitem', { name: '停用并交接', exact: true })).toBeVisible()
  expect(document.querySelector('.gg-team-drawer')).toBeNull()
})

it('aligns usage numbers and preserves tab and header geometry across active, invited and disabled', async () => {
  await mount()
  const tableHeader = document.querySelector('.gg-team-table th')!
  const header = document.querySelector('.gg-team-usage-column')!
  const number = document.querySelector('.gg-team-member-usage > span')!
  expect(getComputedStyle(header).textAlign).toBe('right')
  expect(Math.abs(header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight) - number.getBoundingClientRect().right)).toBeLessThan(1)
  const tabGeometry = () => [...document.querySelectorAll('.gg-team-toolbar [role=tab]')].map(item => {
    const { left, top, width, height } = item.getBoundingClientRect(); return [left, top, width, height]
  })
  const before = tabGeometry(), headingY = tableHeader.getBoundingClientRect().top
  for (const name of [/^待加入/, /^已停用/]) {
    await userEvent.click(page.getByRole('tab', { name }))
    expect(tabGeometry()).toEqual(before)
    expect(document.querySelector('.gg-team-table th')!.getBoundingClientRect().top).toBe(headingY)
  }
  await userEvent.click(page.getByRole('tab', { name: /^在职/ }))
  await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
  const size = (selector: string) => {
    const { width, height } = document.querySelector(selector)!.getBoundingClientRect(); return [width, height]
  }
  expect(size('.gg-team-bulk .gg-team-checkbox > span')).toEqual(size('.gg-team-member .gg-team-checkbox > span'))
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

it('uses the Sheet Escape/native-back path for the drawer, restores focus, then closes the panel', async () => {
  const base = mockTeamApi('admin'), setCaps = vi.fn(base.setCaps), onClose = vi.fn()
  await mount({ ...base, setCaps }, <TeamPanel onClose={onClose} />)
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
  expect(document.activeElement).toBe(row)
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Enter}'); await until('drawer reopens', () => !!document.querySelector('.gg-team-drawer'))
  await act(async () => pressBack())
  expect(document.querySelector('.gg-team-drawer')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledOnce()
})

it('refreshes a cap on page two without discarding that page or either checked ID', async () => {
  const api = await pagedApi(25)
  await mount(api)
  await userEvent.click(page.getByRole('checkbox', { name: '选择成员 0', exact: true }))
  await click('下一页'); await until('page two loads', () => rows()[0]?.textContent?.includes('成员 10') === true)
  await userEvent.click(page.getByRole('checkbox', { name: '选择成员 10', exact: true }))
  await userEvent.click(rows()[0])
  await userEvent.click(document.querySelector<HTMLButtonElement>('.gg-team-inline-cap button')!)
  await userEvent.fill(page.getByRole('textbox', { name: '上限积分' }), '175.25')
  await click('保存')
  await until('the saved cap replaces the old value on page two', () => document.querySelector('.gg-team-inline-cap')?.textContent?.includes('175.25') === true)
  expect(api.setCaps.mock.calls[0][0]).toMatchObject([{ member_id: 'membership-10', cap_credits: '175.25' }])
  expect(document.querySelector('.gg-team-pagination')?.textContent).toContain('11–20，共 25 人')
  expect(document.querySelector('.gg-team-bulk')?.textContent).toContain('已选 2 人')
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('checkbox', { name: '选择成员 10', exact: true })).toHaveAttribute('aria-checked', 'true')
  await click('上一页')
  await expect.element(page.getByRole('checkbox', { name: '选择成员 0', exact: true })).toHaveAttribute('aria-checked', 'true')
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
