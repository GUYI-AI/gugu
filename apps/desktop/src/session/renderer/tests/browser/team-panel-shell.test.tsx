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
import type { TeamApi, TeamRole, TeamDirectoryUsageMember } from '@/features/team/types'
import { mockTeamApi, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
import type { ActiveSeat, PendingSeat, RosterQuery, RosterPage } from '@/features/team/organization'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { platform } from '@/platform'
import { createReactHarness, deferred, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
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
  const people = Array.from({ length: count }, (_, index) => ({ ...(first.members[0] as TeamDirectoryUsageMember),
    id: `membership-${index}`, identity_id: `person-${index}`, name: `成员 ${index}`, email: `member-${index}@example.test` }))
  const counts = { agent_count: 3, working: 1, waiting: 0, idle: 2 }
  const roster = vi.fn(async (input: RosterQuery): Promise<RosterPage> => {
    if (input.tab !== 'active') return base.roster(input)
    const matches = people.filter(person => !input.filter.query || person.name.includes(input.filter.query) || person.email.includes(input.filter.query))
    const start = (input.page - 1) * input.pageSize
    const rows: ActiveSeat[] = matches.slice(start, start + input.pageSize).map(person => ({
      id: person.id, identity_id: person.identity_id, name: person.name, email: person.email, state: 'active', avatar: null,
      role: person.role, revision: person.revision, gugu_number: person.gugu_number, unit_id: null, agent_counts: counts,
    }))
    return { ...await base.roster(input), rows, total_count: matches.length, has_next: start + rows.length < matches.length,
      tab_counts: { active: count, pending: 0, disabled: 1 } }
  })
  const memberUsageBatch = vi.fn<TeamApi['memberUsageBatch']>(async ids => ({ team_id: first.team_id, members: ids.map(member_id => {
    const person = people.find(item => item.id === member_id)!
    return { member_id, cap_credits: person.cap_credits, used_credits: person.used_credits, cap_revision: person.cap_revision, scope: first.scope }
  }) }))
  const setCaps = vi.fn<TeamApi['setCaps']>(async changes => ({ members: changes.map(change => {
    const person = people.find(item => item.id === change.member_id)!
    expect(change.expected_revision).toBe(person.cap_revision)
    person.cap_credits = change.cap_credits
    person.cap_revision++
    return { member_id: person.id, cap_credits: person.cap_credits, used_credits: person.used_credits, revision: person.cap_revision, stop_reason: null }
  }) }))
  return { ...base, roster, memberUsageBatch, setCaps }
}

it.each(['superadmin', 'admin', 'member'] as TeamRole[])('shows only permitted destinations and team credits for %s', async role => {
  const base = mockTeamApi(role), members = vi.fn(base.members), topupOrders = vi.fn(base.topupOrders), usage = vi.fn(base.memberUsageBatch)
  await mount({ ...base, members, topupOrders, memberUsageBatch: usage }, <TeamPanel initialSection={role === 'member' ? 'credits' : 'members'} onClose={() => {}} />)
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
    expect(search.left).toBeGreaterThan(toolbar.left); expect(search.right).toBeLessThan(toolbar.right)
    expect(usage).not.toHaveBeenCalled()
    await userEvent.click(rows()[0])
    const drawer = document.querySelector('.gg-team-drawer')!
    expect(drawer.textContent).toContain('林晓')
    expect(drawer.textContent).not.toMatch(/本月已用|上限积分|126|200/)
    expect(document.querySelector('.gg-team-inline-cap')).toBeNull()
    expect(page.getByRole('button', { name: '充值', exact: true }).query()).toBeNull()
    expect(topupOrders).not.toHaveBeenCalled()
    expect(members).not.toHaveBeenCalled()
  } else {
    await until('administrative seat usage loads', () => Boolean(document.querySelector('.gg-team-member-usage')))
    expect(document.querySelectorAll('.gg-team-toolbar [role=tab]')).toHaveLength(3)
    expect(document.querySelector('.gg-team-page')?.textContent).toContain('lin@example.test')
    expect(document.querySelector('.gg-team-usage-column')?.textContent).toContain('本月积分')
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
  await until('usage loads for measuring', () => Boolean(document.querySelector('.gg-team-member-usage > span')))
  const number = document.querySelector('.gg-team-member-usage > span')!
  expect(getComputedStyle(header).textAlign).toBe('left')
  expect(Math.abs(header.getBoundingClientRect().left + parseFloat(getComputedStyle(header).paddingLeft) - number.parentElement!.getBoundingClientRect().left)).toBeLessThan(1)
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
  expect(size('.gg-team-table th .gg-team-checkbox > span')).toEqual(size('.gg-team-member .gg-team-checkbox > span'))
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

it('uses the real pending tab count and reads only the requested page', async () => {
  const base = mockTeamApi('superadmin')
  const pending: PendingSeat[] = Array.from({ length: 13 }, (_, index) => ({ id: `pending-${index}`, name: `待加入 ${index}`, email: `pending-${index}@example.test`,
    role: 'member', state: 'invited', revision: 1, invited_at: '2026-12-09T01:40:00Z', invitation_state: 'pending', invitation_expires_at: null }))
  const roster = vi.fn(async (input: RosterQuery): Promise<RosterPage> => {
    const basePage = await base.roster(input)
    const projection = { ...basePage, tab_counts: { ...basePage.tab_counts, pending: 13 } }
    if (input.tab !== 'pending') return projection
    const start = (input.page - 1) * input.pageSize, rows = pending.slice(start, start + input.pageSize)
    return { ...projection, rows, has_next: start + rows.length < pending.length, total_count: pending.length }
  })
  await mount({ ...base, roster })
  await userEvent.click(page.getByRole('tab', { name: '待加入 13' }))
  await until('pending page loads', () => rows().length === 10)
  expect(document.querySelector('.gg-team-pagination')?.textContent).toContain('共 13 人')
  expect(document.querySelector('.gg-team-table tbody tr')?.className).toContain('gg-team-invite-row')
  await click('下一页'); await until('page two resolves', () => rows().length === 3)
  expect(document.querySelector('.gg-team-pagination')?.textContent).toContain('11–13，共 13 人')
  expect(roster.mock.calls.some(([input]) => input.tab === 'pending' && input.page === 2 && input.pageSize === 10)).toBe(true)
})

it('jumps directly to a deep filtered page without traversing prior pages', async () => {
  const api = await pagedApi(10_236)
  await mount(api)
  const input = page.getByRole('textbox', { name: '跳至页码' })
  await userEvent.fill(input, '1024'); await userEvent.keyboard('{Enter}')
  await until('the deep page loads', () => rows().length === 6)
  expect(api.roster.mock.calls.map(([arg]) => arg.page)).toEqual([1, 1024])
  expect(document.querySelector('.gg-team-pagination')?.textContent).toContain('10,231–10,236，共 10,236 人')
  await until('the two bounded credit reads start', () => api.memberUsageBatch.mock.calls.length === 2)
  expect(api.memberUsageBatch.mock.calls.map(([ids]) => ids.length)).toEqual([10, 6])
})

it('sends the same department and role filters with the exact all-matching count, once', async () => {
  const api = await pagedApi(22)
  const assignMembers = vi.fn<TeamApi['assignMembers']>(async (payload, revision) => ({
    team_id: 'team-ming', organization_revision: revision + 1, changed_count: 21, selected_count: 'expected_count' in payload ? payload.expected_count : payload.member_ids.length,
  }))
  await mount({ ...api, assignMembers })
  await click('部门筛选')
  await userEvent.click(page.getByRole('checkbox', { name: '研发部', exact: true }))
  await userEvent.keyboard('{Escape}')
  await click('角色筛选')
  await userEvent.click(page.getByRole('checkbox', { name: '超管', exact: true }))
  await userEvent.keyboard('{Escape}')
  await until('the filtered page resolves', () => rows().length === 10)
  await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
  await click('选中筛出来的全部 22 人')
  await click('调部门')
  await userEvent.click(page.getByRole('button', { name: '设计组', exact: true }))
  await until('the exact selection is changed atomically', () => assignMembers.mock.calls.length === 1)
  expect(assignMembers.mock.calls[0][0]).toEqual({
    unit_id: 'unit-design', filter: { unit_ids: ['unit-dev'], roles: ['superadmin'] }, expected_count: 22,
  })
  expect(assignMembers.mock.calls[0][1]).toBe(1)
})

it('never turns a rejected filtered cap into per-seat writes or a fake success', async () => {
  const api = await pagedApi(125), setCapsFiltered = vi.fn<TeamApi['setCapsFiltered']>().mockRejectedValue(new TeamApiError('workspace_selection_changed', 409))
  await mount({ ...api, setCapsFiltered })
  await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
  await click('选中筛出来的全部 125 人')
  await click('设置成员上限')
  await userEvent.fill(page.getByRole('textbox', { name: '上限积分' }), '99.25')
  await click('保存')
  await until('the conflict remains visible', () => document.querySelector('.gg-team-dialog [role=alert]')?.textContent?.includes('请重新确认') === true)
  expect(setCapsFiltered.mock.calls[0][0]).toEqual({ filter: {}, expected_count: 125, cap_credits: '99.25' })
  expect(api.setCaps).not.toHaveBeenCalled()
  expect(document.querySelector('.gg-team-bulk')?.textContent).toContain('已选 125 人')
})

it('refuses an over-100 cross-page selection explicitly rather than truncating the command', async () => {
  const api = await pagedApi(110), setCaps = vi.fn(api.setCaps)
  await mount({ ...api, setCaps })
  for (let index = 0; index < 11; index++) {
    await until(`page ${index} loads`, () => rows()[0]?.textContent?.includes(`成员 ${index * 10}`) === true)
    await userEvent.click(page.getByRole('checkbox', { name: '选择本页成员' }))
    if (index < 10) await click('下一页')
  }
  expect(document.querySelector('.gg-team-bulk')?.textContent).toContain('一次最多设置 100 人，请减少选择。')
  expect(page.getByRole('button', { name: '设置成员上限', exact: true }).query()).toBeNull()
  expect(setCaps).not.toHaveBeenCalled(); expect(document.querySelector('.gg-team-dialog')).toBeNull()
})

function heldCapReads() {
  const base = mockTeamApi('admin')
  type Usage = Awaited<ReturnType<TeamApi['memberUsageBatch']>>
  const requests: { ids: string[]; signal: AbortSignal | undefined; answer: ReturnType<typeof deferred<Usage>> }[] = []
  const memberUsageBatch: TeamApi['memberUsageBatch'] = (ids, signal) => {
    if (ids.length !== 1) return base.memberUsageBatch(ids, signal)
    const answer = deferred<Usage>()
    requests.push({ ids, signal, answer })
    return answer.promise
  }
  return { api: { ...base, memberUsageBatch }, requests, usage: base.memberUsageBatch }
}

const capDialog = () => document.querySelector('.gg-team-dialog')
const capInput = () => capDialog()?.querySelector<HTMLInputElement>('input[inputmode=decimal]') ?? null
const selectCapSeat = (name: string) => userEvent.click(page.getByRole('checkbox', { name, exact: true }))
const closeCapDialog = () => userEvent.click(capDialog()!.querySelector<HTMLButtonElement>('.gg-team-dialog-heading button')!)

it('keeps explicit cap reads isolated across dismissal, changed seats, and reopening the same seat', async () => {
  const { api, requests, usage } = heldCapReads()
  await mount(api)
  await selectCapSeat('选择林晓')
  await click('设置成员上限')
  await until('the first cap read starts', () => requests.length === 1)
  expect(requests[0].ids).toEqual(['member-lin'])
  expect(capDialog()?.querySelector('[role=status]')).not.toBeNull()
  expect(capInput()).toBeNull()
  await closeCapDialog()
  await until('closing cancels the first read', () => requests[0].signal?.aborted === true && !capDialog())

  await selectCapSeat('选择林晓')
  await selectCapSeat('选择周宁')
  await click('设置成员上限')
  await until('the new cap read starts', () => requests.length === 2)
  expect(requests[1].ids).toEqual(['member-zhou'])
  await act(async () => requests[0].answer.resolve(await usage(['member-lin'])))
  expect(capInput(), 'the dismissed read cannot expose a form while another selection loads').toBeNull()
  await act(async () => requests[1].answer.resolve(await usage(['member-zhou'])))
  await until('the current seat cap is editable', () => capInput()?.value === '150')
  expect(capDialog()?.textContent).toContain('周宁')

  await closeCapDialog()
  await click('设置成员上限')
  await until('reopening the same selection reads again', () => requests.length === 3)
  expect(requests[2].ids).toEqual(['member-zhou'])
  expect(capInput(), 'a previous opening must not supply the submit revision').toBeNull()
  await closeCapDialog()
  expect(requests[2].signal?.aborted).toBe(true)
  await act(async () => requests[2].answer.resolve(await usage(['member-zhou'])))
  expect(capDialog()).toBeNull()
})

it('shows cap read errors and cancels an unresolved retry when dismissed', async () => {
  const { api, requests, usage } = heldCapReads()
  await mount(api)
  await selectCapSeat('选择林晓')
  await click('设置成员上限')
  await until('the cap read starts', () => requests.length === 1)
  await act(async () => requests[0].answer.reject(new TeamApiError('dependency_unavailable')))
  await until('the cap read error is visible', () => Boolean(capDialog()?.querySelector('[role=alert]')))
  expect(capInput()).toBeNull()

  await click('重试')
  await until('the retry starts and shows loading again', () => requests.length === 2 && Boolean(capDialog()?.querySelector('[role=status]')))
  expect(requests[1].ids).toEqual(['member-lin'])
  await closeCapDialog()
  expect(requests[1].signal?.aborted, 'the same dialog owns cancellation of the retry').toBe(true)
  await act(async () => requests[1].answer.resolve(await usage(['member-lin'])))
  expect(capDialog()).toBeNull()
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

it('keeps shared row context actions and inline invitations working in the phone roster', async () => {
  await page.viewport(390, 844)
  const base = mockTeamApi('admin'), setCaps = vi.fn(base.setCaps), invite = vi.fn(base.invite)
  harness = createReactHarness(); teamApiDouble.current = { ...base, setCaps, invite }
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><SettingsPanel mobile inline initialSection="team" pane="detail" /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the existing phone rows load', () => document.querySelectorAll('.gg-team-member').length === 3)
  expect(document.querySelector('.gg-team-nav')).toBeNull()
  expect(page.getByRole('button', { name: '管理许澄', exact: true }).query()).toBeNull()
  await userEvent.click(rows()[2], { button: 'right' })
  await userEvent.click(page.getByRole('menuitem', { name: '设置成员上限', exact: true }))
  await until('the authorized cap load completes', () => Boolean(document.querySelector('.gg-team-roster-cap-dialog.gg-team-glass')))
  await userEvent.click(page.getByRole('checkbox', { name: '不设个人上限' }))
  await click('保存')
  await until('the shared cap command completes', () => setCaps.mock.calls.length === 1 && !document.querySelector('.gg-team-dialog'))
  expect(setCaps.mock.calls[0][0][0].cap_credits).toBeNull()
  await userEvent.click(page.getByRole('tab', { name: /^待加入/ }))
  expect(invite).not.toHaveBeenCalled()
  await userEvent.fill(page.getByRole('textbox', { name: '成员邮箱', exact: true }), 'phone-new@example.test')
  await userEvent.keyboard('{Enter}')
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
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi('admin', { roster: async () => { throw new TeamApiError('forbidden') } })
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

it.each([false, true])('shows recent activity for non-admins and only queries the visible page (phone=%s)', async phone => {
  if (phone) await page.viewport(390, 844)
  const base = await pagedApi(12)
  const foreground = vi.fn<TeamApi['memberForegroundActivity']>(async ids => ({
    [ids[0]!]: new Date().toISOString(),
    [ids[1]!]: new Date(Date.now() - 7.5 * 60_000).toISOString(),
  }))
  const ordinary = mockTeamApi('member')
  const roster = vi.fn(async (options: RosterQuery) => {
    const current = await base.roster(options)
    return { ...current, rows: current.rows.map(row => {
      if (row.state !== 'active') return row
      const { email: _email, ...visible } = row
      return visible
    }) }
  })
  await mount({ ...ordinary, roster, memberForegroundActivity: foreground }, <TeamPage phone={phone} />)
  await until('recent dates are rendered in the roster', () => document.querySelector('td.gg-team-recent-column')?.textContent === '在线')
  const cells = () => [...document.querySelectorAll('td.gg-team-recent-column')]
  expect(cells()[0]?.textContent).toBe('在线')
  expect(cells()[1]?.textContent).toBe('7 分钟前')
  expect(cells()[2]?.textContent).toBe('—')
  expect(cells()[0]?.getBoundingClientRect().width).toBeGreaterThan(0)
  if (!phone) {
    await act(async () => { await i18n.changeLanguage('en-US') })
    expect(cells()[0]?.textContent).toBe('Online')
    expect(cells()[1]?.textContent).toBe('7 minutes ago')
    await act(async () => { await i18n.changeLanguage('zh-CN') })
  }
  const size = phone ? 8 : 10
  expect(foreground.mock.calls).toHaveLength(1)
  expect(foreground.mock.calls[0]?.[0]).toEqual(Array.from({ length: size }, (_, i) => `membership-${i}`))
  await click('下一页')
  await until('the new page uses only its own seat IDs', () => foreground.mock.calls.length === 2)
  expect(foreground.mock.calls[1]?.[0]).toEqual(Array.from({ length: 12 - size }, (_, i) => `membership-${i + size}`).sort())
})


it('starts and stops the authenticated shell reporter even when no Team Panel opens', async () => {
  const previous = { kind: platform.kind, subscribeAppActive: platform.subscribeAppActive }
  const stopHost = vi.fn()
  let hostEvent = (_active: boolean): void => {}
  platform.kind = 'electron'
  platform.subscribeAppActive = follow => { hostEvent = follow; return stopHost }
  const recordMemberHeartbeat = vi.fn<TeamApi['recordMemberHeartbeat']>().mockResolvedValueOnce(false).mockResolvedValue(true)
  const memberForegroundActivity = vi.fn<TeamApi['memberForegroundActivity']>(async () => ({
    'member-lin': new Date(Date.now() - 239_000).toISOString(),
  }))
  try {
    harness = createReactHarness()
    teamApiDouble.current = mockTeamApi('member', { recordMemberHeartbeat, memberForegroundActivity })
    await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>
      <main>Deep-linked chat</main>
    </TeamAccessGate></TeamProvider>, { auth: teamUser })
    await expect.element(page.getByText('Deep-linked chat')).toBeVisible()
    expect(document.querySelector('[data-testid=team-page]')).toBeNull()
    expect(recordMemberHeartbeat).not.toHaveBeenCalled()
    await act(async () => { hostEvent(true) })
    expect(recordMemberHeartbeat).toHaveBeenCalledTimes(1)
    expect(memberForegroundActivity).toHaveBeenCalledTimes(1)
    expect(memberForegroundActivity.mock.calls[0]?.[0]).toEqual(['member-lin'])
    await act(async () => { hostEvent(false); hostEvent(true) })
    expect(recordMemberHeartbeat).toHaveBeenCalledTimes(2)
    expect(memberForegroundActivity).toHaveBeenCalledTimes(1)
    await harness.render(<main>Signed out</main>)
    expect(stopHost).toHaveBeenCalledTimes(1)
    hostEvent(true)
    expect(recordMemberHeartbeat).toHaveBeenCalledTimes(2)
  } finally {
    Object.assign(platform, previous)
  }
})
