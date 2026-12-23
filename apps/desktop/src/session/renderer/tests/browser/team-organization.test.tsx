import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamPanel } from '@/features/team/TeamPanel'
import { TeamMobilePage } from '@/features/team/TeamMobilePage'
import { TeamApiError } from '@/session/shared/team/errors'
import type { TeamApi } from '@/session/shared/team/types'
import { mockTeamApi, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { SettingsPanel } from '@/components/SettingsPanel'
import { pressBack } from '@/components/ui/sheetStack'
import { queryClient } from '@/lib/replica'
import { createReactHarness, deferred, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/lib/stores/app-state'

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => { await page.viewport(1440, 900); document.documentElement.dataset.theme = 'light'; await i18n.changeLanguage('zh-CN') })
afterEach(() => { harness?.cleanup(); queryClient.clear() })
async function mount(api: TeamApi, node: React.ReactNode = <TeamPanel onClose={() => {}} />) {
  harness = createReactHarness(); teamApiDouble.current = api
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>{node}</TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the organization is drawn', () => document.querySelector('[data-section=organization]') !== null)
  await settled()
}
/** The page opens on the sky; these tests are about the tree. */
async function mountTree(api: TeamApi, node?: React.ReactNode) {
  await mount(api, node)
  await userEvent.click(page.getByRole('tab', { name: '组织树', exact: true }))
  await settled()
}
const settled = () => Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)))
const card = (name: string) => page.getByRole('treeitem', { name, exact: true })
const names = () => [...document.querySelectorAll('[role=treeitem]')].map(item => item.getAttribute('aria-label'))
async function menu(name: string, item: string) {
  await userEvent.hover(card(name)); await userEvent.click(page.getByRole('button', { name: `管理${name}`, exact: true }))
  await userEvent.click(page.getByRole('menuitem', { name: item, exact: true }))
}
it('opens at the fitted position without animating the tree from the origin', async () => {
  await mount(mockTeamApi('superadmin'))
  const transitions: string[] = []
  const record = (event: TransitionEvent) => {
    if ((event.target as Element).matches('.gg-team-canvas-world')) transitions.push(event.propertyName)
  }
  document.addEventListener('transitionrun', record)
  try {
    await userEvent.click(page.getByRole('tab', { name: '组织树', exact: true }))
    await until('the tree has a measured root', () => Boolean(document.querySelector('.gg-team-canvas-world [data-kind=root]')))
    await settled()
    expect(transitions).not.toContain('transform')
  } finally { document.removeEventListener('transitionrun', record) }
})

function spied(role: 'superadmin' | 'admin' | 'member' = 'superadmin') {
  const base = mockTeamApi(role)
  return { ...base, changeDepartment: vi.fn(base.changeDepartment), assignMembers: vi.fn(base.assignMembers), roster: vi.fn(base.roster) }
}

const sky = () => document.querySelector<HTMLElement>('[data-testid=team-sky]')!
const word = (name: string) => page.getByRole('button', { name }).filter({ has: page.getByText(name.split(' ')[0], { exact: true }) }).first()

it('opens on the sky, goes into a department and the one inside it, and comes back up by the empty sky or the path', async () => {
  const api = spied()
  await mount(api)
  await expect.element(page.getByRole('tab', { name: '星图', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect(sky().dataset.focus).toBe('root')
  const ray = sky().querySelector('.gg-team-sky-sector [data-rays]')!
  expect(getComputedStyle(ray).stroke).not.toBe('none')
  expect(api.roster).not.toHaveBeenCalled()
  await expect.element(page.getByText('9 个智能体在用')).toBeVisible()
  await userEvent.click(word('研发部'))
  await until('the department is in view', () => sky().dataset.focus === 'unit-dev')
  await expect.element(page.getByRole('navigation', { name: '组织图' })).toHaveTextContent('全团队研发部')
  await settled()
  await userEvent.click(word('移动小队'))
  await until('the team inside it is in view', () => sky().dataset.focus === 'unit-mobile')
  await expect.element(word('林晓')).toBeVisible()
  await settled()
  await userEvent.click(page.getByTestId('team-sky'), { position: { x: 20, y: 20 } })
  await until('one level up', () => sky().dataset.focus === 'unit-dev')
  await userEvent.click(page.getByRole('navigation', { name: '组织图' }).getByRole('button', { name: '全团队' }))
  await until('the whole team again', () => sky().dataset.focus === 'root')
})

it('moves the branch and the ends of its curves together before showing labels and flow', async () => {
  await mount(spied())
  const active = () => sky().querySelector<HTMLElement>('.gg-team-sky-projection > .gg-team-sky-scene')!
  const exit = sky().querySelector<HTMLElement>('.gg-team-sky-exit')!
  const samples: { gap: number; old: number; next: number; flow: string }[] = []
  let frame = 0
  const sample = () => {
    const layer = active()
    const edge = layer.querySelector<SVGPathElement>('.gg-team-sky-edge')
    if (edge && layer.hasAttribute('data-flying')) {
      const core = layer.querySelector<SVGGElement>('[data-star="unit-dev"]')!
      const matrix = new DOMMatrix(getComputedStyle(core).transform), radius = core.querySelector<SVGCircleElement>('.gg-team-sky-core')!.r.baseVal.value
      const line = edge.getPointAtLength(0)
      samples.push({
        gap: Math.hypot(line.x - matrix.e - radius * matrix.a - 3, line.y - matrix.f),
        old: Number(getComputedStyle(exit.querySelector('.gg-team-sky-center')!).opacity),
        next: Number(getComputedStyle(layer.querySelector('.gg-team-sky-focus')!).opacity),
        flow: getComputedStyle(layer.querySelector('.gg-team-sky-flow')!).display,
      })
    }
    frame = requestAnimationFrame(sample)
  }
  try {
    frame = requestAnimationFrame(sample)
    await userEvent.click(word('研发部'))
    await until('the department settles', () => sky().dataset.focus === 'unit-dev' && !active().hasAttribute('data-flying'))
  } finally { cancelAnimationFrame(frame) }
  expect(samples.some(s => s.old > 0 && s.next === 0)).toBe(true)
  expect(samples.some(s => s.old === 0 && s.next > 0)).toBe(true)
  expect(samples.every(s => s.gap < .25 && s.flow === 'none')).toBe(true)
  expect(exit.childElementCount).toBe(0)
  expect(getComputedStyle(active().querySelector('.gg-team-sky-flow')!).display).not.toBe('none')
})

it('clears the outgoing phone layer and restores its scale when a user returns mid-flight', async () => {
  await page.viewport(390, 844)
  await mount(spied(), <div className="gg-settings-body" data-team-settings style={{ display: 'flex', height: 844 }}><TeamMobilePage /></div>)
  const layer = () => sky().querySelector<HTMLElement>('.gg-team-sky-projection')!
  const initial = layer().getBoundingClientRect()
  await userEvent.click(word('研发部'))
  await until('the previous map is inert', () => !!sky().querySelector('.gg-team-sky-exit[inert] > [data-flying]'))
  await userEvent.click(page.getByTestId('team-sky'), { position: { x: 20, y: 20 } })
  await until('the whole team settles', () => sky().dataset.focus === 'root' && !sky().querySelector('[data-flying]'))
  expect(sky().querySelectorAll('.gg-team-sky-scene')).toHaveLength(1)
  expect(sky().querySelectorAll('.gg-team-sky-row')).toHaveLength(0)
  expect(layer().getBoundingClientRect().width).toBeCloseTo(initial.width, 1)
  expect(layer().getBoundingClientRect().height).toBeCloseTo(initial.height, 1)
})

it('does not retain the previous map when reduced motion is on', async () => {
  await mount(spied())
  const query = window.matchMedia.bind(window)
  const media = vi.spyOn(window, 'matchMedia').mockImplementation(name =>
    query(name === '(prefers-reduced-motion: reduce)' ? '(min-width: 0px)' : name))
  try {
    await userEvent.click(word('研发部'))
    await expect.element(word('移动小队')).toBeVisible()
    expect(sky().querySelector('[data-flying]')).toBeNull()
    expect(sky().querySelector('.gg-team-sky-exit')!.childElementCount).toBe(0)
  } finally { media.mockRestore() }
})

it('opens a person from the sky, and takes a searched department into view', async () => {
  await mount(spied())
  await userEvent.fill(page.getByPlaceholder('搜索成员、部门或智能体'), '移动小队')
  await userEvent.click(page.getByRole('group', { name: '搜索成员、部门或智能体' }).getByRole('button', { name: /^移动小队/ }))
  await until('the department is in view', () => sky().dataset.focus === 'unit-mobile')
  await settled()
  await userEvent.click(word('林晓'))
  await expect.element(page.getByRole('complementary', { name: '林晓' })).toBeVisible()
  expect(sky().dataset.focus).toBe('unit-mobile')
  const person = page.getByRole('complementary', { name: '林晓' })
  await expect.element(person.getByRole('button', { name: /测试群/ })).toBeVisible()
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/5134-sky-person.png' })
  await userEvent.click(person.getByRole('button', { name: /测试群/ }))
  const group = page.getByRole('complementary', { name: '测试群' })
  await expect.element(group.getByPlaceholder('搜索智能体')).toBeVisible()
  await expect.element(group.getByText('测试智能体').first()).toBeVisible()
  // The cached group summary says two. The page currently reports one, including the status split.
  expect(group.getByText('全部 1 个', { exact: true }).elements()).toHaveLength(1)
  expect(group.element().querySelector('footer')?.textContent).toContain('共 1 个')
  const legend = group.element().querySelector('.gg-team-agent-legend')!
  expect(legend.textContent).toBe('工作中 1 · 等人 0 · 空闲 0')
  expect(legend.querySelector('span')?.getAttribute('title')).toContain('100%')
  const parts = [...legend.children].map(part => part.getBoundingClientRect())
  expect(parts).toHaveLength(5)
  for (const i of [1, 3]) expect(parts[i].left - parts[i - 1].right).toBeCloseTo(parts[i + 1].left - parts[i].right, 1)
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/5134-sky-group.png' })
  const path = page.getByRole('navigation', { name: '组织图' })
  const currentGroup = path.getByRole('button', { name: '测试群' })
  await userEvent.click(currentGroup)
  expect(group.query()).not.toBeNull()
  expect(currentGroup.element().getAttribute('aria-current')).toBe('page')
  await userEvent.click(path.getByRole('button', { name: '林晓' }))
  await expect.element(person).toBeVisible()
  await userEvent.click(page.getByRole('navigation', { name: '组织图' }).getByRole('button', { name: '移动小队' }))
  await expect.element(person).not.toBeInTheDocument()
  await expect.element(word('林晓')).toBeVisible()
})

it('opens a visible birth group from the department preview, keeping the owner on the return path', async () => {
  const base = spied(), memberAgents = vi.fn(base.memberAgents)
  await mount({ ...base, memberAgents })
  await userEvent.click(word('设计组'))
  const preview = page.getByRole('button', { name: /测试群/ })
  await expect.element(preview).toBeVisible()
  expect(sky().querySelector('.gg-team-sky-focus')?.textContent).toContain('没有负责人')
  expect(memberAgents).not.toHaveBeenCalled()
  await userEvent.click(preview)
  const pane = page.getByRole('complementary', { name: '测试群' })
  await expect.element(pane.getByPlaceholder('搜索智能体')).toBeVisible()
  expect(memberAgents.mock.calls[0][0]).toBe('member-xu')
  expect(memberAgents.mock.calls[0][1]).toMatchObject({ kind: 'group', id: 'group-fixture' })
  await userEvent.click(page.getByRole('navigation', { name: '组织图' }).getByRole('button', { name: '许澄' }))
  await expect.element(page.getByRole('complementary', { name: '许澄' })).toBeVisible()
})

it('previews disclosed agents for a private group list and never reads a private owner’s details', async () => {
  const base = spied(), memberAgents = vi.fn(base.memberAgents)
  const memberBirthGroups = vi.fn<TeamApi['memberBirthGroups']>(async () => { throw new TeamApiError('workspace_member_unavailable') })
  const roster: TeamApi['roster'] = async query => {
    const data = await base.roster(query)
    if (!query.directOnly || query.filter.unit_ids?.[0] !== 'unit-design') return data
    const person = data.rows[0]
    if (person.state !== 'active') throw Error('expected one active seat')
    return { ...data, total_count: 2, rows: [person, { ...person, id: 'hidden', name: '保密成员', agents: 'dozens' }] }
  }
  await mount({ ...base, roster, memberBirthGroups, memberAgents })
  await userEvent.click(word('设计组'))
  await expect.element(word('保密成员')).toBeVisible()
  await expect.element(word('保密成员')).toHaveTextContent('几十个智能体')
  await expect.element(page.getByText('测试智能体', { exact: true })).toBeVisible()
  expect(memberBirthGroups.mock.calls.map(call => call[0])).toEqual(['member-xu'])
  expect(memberAgents.mock.calls.map(call => call.slice(0, 2))).toEqual([['member-xu', null]])
})

it('distinguishes a group total from search results across pages', async () => {
  const base = spied()
  const memberAgents = vi.fn<TeamApi['memberAgents']>(async (id, group, page, size, signal, query) => {
    const data = await base.memberAgents(id, group, page, size, signal)
    if (!group) return data
    const total = query ? 1 : 9, start = (page - 1) * size
    const counts = query ? undefined : { agent_count: total, working: 1, waiting: 3, idle: 5 }
    const rows = Array.from({ length: Math.min(total - start, size) }, (_, index) => ({ ...data.rows[0], id: String(start + index),
      name: query || 'Agent ' + (start + index) }))
    return { ...data, rows, counts, total_count: total, has_next: start + size < total }
  })
  await mount({ ...base, memberAgents })
  await userEvent.click(word('设计组')); await settled()
  await userEvent.click(word('许澄'))
  await userEvent.click(page.getByRole('button', { name: /测试群/ }))
  const panel = page.getByRole('complementary', { name: '测试群' })
  await expect.element(panel.getByText('全部 9 个')).toBeVisible()
  expect(getComputedStyle(panel.element()).backgroundColor).toBe('rgb(255, 255, 255)')
  await userEvent.click(panel.getByRole('button', { name: '下一页' }))
  await expect.element(panel.getByText('Agent 8', { exact: true })).toBeVisible()
  expect(panel.element().querySelector('footer')?.textContent).toContain('8–9，共 9 个')
  await userEvent.fill(panel.getByPlaceholder('搜索智能体'), '唯一匹配')
  await expect.element(panel.getByText('唯一匹配', { exact: true })).toBeVisible()
  expect(panel.element().querySelector('footer')?.textContent).toContain('命中 1 个')
  await expect.element(panel.getByText('全部 9 个')).toBeVisible()
  expect(getComputedStyle(panel.element()).backgroundColor).toBe('rgb(255, 255, 255)')
  await userEvent.clear(panel.getByPlaceholder('搜索智能体'))
  await until('the unfiltered count returns', () => panel.element().querySelector('footer')?.textContent?.includes('共 9 个') === true)
})

it('keeps one person heading while loading and when agents have no group rows', async () => {
  const base = spied(), pending = deferred<Awaited<ReturnType<TeamApi['memberBirthGroups']>>>()
  const empty = { ...await base.memberBirthGroups('member-xu', 1, false), total_count: 0, rows: [], others: [] }
  await mount({ ...base, memberBirthGroups: () => pending.promise })
  await userEvent.click(word('设计组'))
  await settled()
  await userEvent.click(word('许澄'))
  const person = page.getByRole('complementary', { name: '许澄' })
  try {
    await expect.element(person.getByText('许澄的智能体', { exact: true })).toBeVisible()
    expect(person.element().querySelectorAll('header')).toHaveLength(1)
  } finally { pending.resolve(empty) }
  await expect.element(person.getByPlaceholder('搜索智能体')).toBeVisible()
  expect(person.element().querySelectorAll('header')).toHaveLength(1)
  expect(person.getByText('许澄的智能体', { exact: true }).elements()).toHaveLength(1)
  await expect.element(person.getByText('测试智能体').first()).toBeVisible()
})

it('keeps the longer desktop department list on the map and pages and searches within the department', async () => {
  const base = spied()
  const roster = vi.fn<TeamApi['roster']>(async input => {
    const data = await base.roster(input)
    if (input.filter.unit_ids?.[0] !== 'unit-design' || input.filter.query) return data
    const [seat] = (await base.roster({ ...input, page: 1 })).rows
    const people = Array.from({ length: 14 }, (_, i) => ({ ...seat, id: `seat-${i}`, name: `设计师 ${i}` }))
    return { ...data, rows: people.slice((input.page - 1) * input.pageSize, input.page * input.pageSize),
      total_count: people.length, has_next: input.page * input.pageSize < people.length, direct_agent_count: 42 }
  })
  const departments = async () => {
    const tree = await base.departments()
    const design = tree.nodes.find(node => node.id === 'unit-design')!
    design.member_count = design.direct_member_count = 14
    design.agents = { agent_count: 42, working: 14, idle: 14, waiting: 14 }
    return tree
  }
  await mount({ ...base, departments, roster })
  await userEvent.click(word('设计组'))
  await settled()
  const more = page.getByRole('button', { name: /还有 8 人/ })
  await expect.element(more).toHaveTextContent('24 个智能体')
  await userEvent.click(more)
  const list = page.getByRole('complementary', { name: '设计组' })
  await expect.element(list.getByText('设计师 9', { exact: true })).toBeVisible()
  expect(list.element().querySelector('footer')?.textContent).toContain('共 14 人')
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/5134-sky-department.png' })
  await userEvent.click(list.getByRole('button', { name: '下一页' }))
  await expect.element(list.getByText('设计师 13')).toBeVisible()
  await userEvent.fill(list.getByPlaceholder('搜索名字'), '许澄')
  await expect.element(list.getByText('许澄')).toBeVisible()
  expect(roster.mock.calls.some(([input]) => input.page === 1 && input.filter.query === '许澄' && input.filter.unit_ids?.[0] === 'unit-design')).toBe(true)
  await userEvent.click(list.getByRole('button', { name: '收起' }))
  expect(sky().dataset.focus).toBe('unit-design')
})

it('fits the phone map above its legend and retains units for approximate sizes', async () => {
  await page.viewport(390, 844)
  const base = spied(), tree = await base.departments()
  const source = tree.nodes.find(node => node.id === 'unit-design')!
  const sizes = [2431, 1190, 1080, 954, 864, 754, 749, 656, 607, 558, 448, 303]
  const nodes = sizes.map((member_count, i) => ({ ...source, member_count, direct_member_count: member_count,
    id: i === 5 ? source.id : 'dept-' + i, name: i === 5 ? '产品设计部' : '部门 ' + i }))
  const roster: TeamApi['roster'] = async input => {
    const result = await base.roster(input)
    return { ...result, rows: result.rows.map(row => row.state === 'active' ? { ...row, agents: 'thousands' } : row) }
  }
  await mount({ ...base, roster, departments: async () => ({ ...tree, nodes, unassigned: { ...tree.unassigned, member_count: 40 } }) },
    <div style={{ display: 'flex', height: 844 }}><SettingsPanel mobile inline initialSection="team" pane="detail" /></div>)
  await expect.element(word('产品设计部')).toBeVisible()
  const stage = sky().getBoundingClientRect()
  const ring = [...sky().querySelectorAll('.gg-team-sky-core')].map(n => n.getBoundingClientRect())
  const left = Math.min(...ring.map(r => r.left)), right = Math.max(...ring.map(r => r.right))
  expect(right - left).toBeGreaterThan(150)
  expect(right - left).toBeLessThan(164)
  const center = sky().querySelector('.gg-team-sky-center')!.getBoundingClientRect()
  const legend = sky().querySelector('.gg-team-canvas-legend')!.getBoundingClientRect()
  expect(Math.abs(center.top + center.height / 2 - (stage.top + legend.top) / 2)).toBeLessThan(4)
  expect(sky().querySelectorAll('.gg-team-sky-word')).toHaveLength(13)
  await userEvent.click(word('产品设计部'))
  await expect.element(word('许澄')).toHaveTextContent('上千个智能体')
})

it.each([
  { locale: 'en', width: 320, scale: 1.5, label: 'Agents you can see', lines: 2, count: '0 agents', estimate: 'Thousands of agents' },
  { locale: 'en', width: 360, scale: 1.5, label: 'Agents you can see', lines: 2, count: '0 agents', estimate: 'Thousands of agents' },
  { locale: 'en', width: 412, scale: 1, label: 'Agents you can see', lines: 2, count: '0 agents', estimate: 'Hundreds of agents' },
  { locale: 'en', width: 393, scale: 1.25, label: 'Agents you can see', lines: 2, count: '0 agents', estimate: 'Thousands of agents' },
  { locale: 'en', width: 320, scale: 1.25, label: 'Agents you can see', lines: 2, count: '0 agents', estimate: 'Thousands of agents' },
  { locale: 'zh-CN', width: 360, scale: 1.25, label: '你能看到的', lines: 1, count: '0 个智能体', estimate: '上千个智能体' },
])('fits the focused label and member counts on the $locale phone sky at $width px and scale $scale', async ({ locale, width, scale, label, lines, count, estimate }) => {
  await page.viewport(width, 778)
  await i18n.changeLanguage(locale)
  const base = spied(), style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  const roster: TeamApi['roster'] = async input => {
    const data = await base.roster(input), seat = data.rows[0]
    if (input.filter.unit_ids?.[0] !== 'unit-mobile' || seat?.state !== 'active') return data
    const names = scale === 1.25 ? ['Alexandria Montgomery', 'Christopher Jenkins', 'Taylor Montgomery']
      : ['Alexandria Montgomery Example', '赵Luna张小北 Montgomery Example', '南宫西门欧阳诸葛司马 Example']
    const bucket = width === 412 ? 'hundreds' : 'thousands'
    return { ...data, total_count: names.length, rows: names.map((name, i) => ({
      ...seat, id: seat.id + i, identity_id: seat.identity_id + i, name, agents: i < 2 ? bucket : { agent_count: 0, working: 0, waiting: 0, idle: 0 },
    })) }
  }
  style.setProperty('--text-scale', String(scale))
  try {
    await mount({ ...base, roster }, <div style={{ display: 'flex', height: 778 }}><TeamMobilePage /></div>)
    const focus = async (name: string) => {
      await userEvent.click(word(name))
      await until('the new focus settles', () => sky().querySelector('.gg-team-sky-focus strong')?.textContent === name && !sky().querySelector('[data-flying]'))
      const badge = sky().querySelector<HTMLElement>('.gg-team-sky-focus small')!
      return { text: badge.textContent, lines: badge.clientHeight / parseFloat(getComputedStyle(badge).lineHeight), fits: badge.scrollWidth <= badge.clientWidth }
    }
    const department = await focus('研发部')
    const rows = [...sky().querySelectorAll<HTMLElement>('.gg-team-sky-item')]
    const avatars = sky().querySelectorAll('.gg-team-sky-person')
    const canvas = document.createElement('canvas').getContext('2d')!
    const counts = rows.map(row => row.querySelector('i')!.textContent)
    for (const [i, row] of rows.entries()) {
      const box = row.getBoundingClientRect(), avatar = avatars[i].getBoundingClientRect()
      const name = row.querySelector('b')!, total = row.querySelector('i')!
      expect(name.clientWidth).toBeGreaterThan(0)
      canvas.font = getComputedStyle(name).font
      const minimum = canvas.measureText(name.textContent![0] + '…').width
      expect(name.getBoundingClientRect().width).toBeGreaterThanOrEqual(minimum)
      expect(name.clientWidth).toBeLessThan(name.scrollWidth)
      expect(total.scrollWidth).toBeLessThanOrEqual(total.clientWidth)
      expect(total.getBoundingClientRect().right).toBeLessThanOrEqual(sky().getBoundingClientRect().right)
      expect(box.top + box.height / 2).toBeCloseTo(avatar.top + avatar.height / 2, 1)
      const x = box.left + box.width / 2
      for (const y of [box.top + 1, box.bottom - 1]) expect(document.elementFromPoint(x, y)?.closest('button')).toBe(row)
      if (i) expect(box.top).toBeGreaterThan(rows[i - 1].getBoundingClientRect().bottom)
    }
    const group = await focus('移动小队')
    for (const badge of [department, group]) expect(badge).toEqual({ text: label, lines, fits: true })
    expect(counts).toEqual([estimate, estimate, count])
  } finally { style.setProperty('--text-scale', previous) }
})

it('keeps the remaining people inside the phone sky below the last member at 150%', async () => {
  const height = 778, header = 64, people = 6
  await page.viewport(320, height)
  await i18n.changeLanguage('en')
  const base = spied(), style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  const roster: TeamApi['roster'] = async input => {
    const data = await base.roster(input), seat = data.rows[0]
    if (input.filter.unit_ids?.[0] !== 'unit-mobile' || seat?.state !== 'active') return data
    const rows = Array.from({ length: people }, (_, i) => ({
      ...seat, id: seat.id + i, identity_id: seat.identity_id + i, name: 'Member ' + i, agents: 'thousands' as const,
    }))
    return { ...data, rows, total_count: rows.length }
  }
  style.setProperty('--text-scale', '1.5')
  try {
    await mount({ ...base, roster }, <div style={{ display: 'flex', height: height - header }}><TeamMobilePage /></div>)
    await userEvent.click(word('研发部'))
    await until('the preview settles', () => !!sky().querySelector('[data-rest]') && !sky().querySelector('[data-flying]'))
    const members = sky().querySelectorAll('[data-member]')
    const rest = sky().querySelector<HTMLElement>('[data-rest]')!
    expect(members.length).toBeGreaterThan(0)
    expect(rest.textContent).toBe(`${people - members.length} more people`)
    expect(rest.scrollWidth).toBeLessThanOrEqual(rest.clientWidth)
    const text = document.createRange()
    text.selectNodeContents(rest)
    const box = text.getBoundingClientRect()
    expect(box.right).toBeLessThanOrEqual(sky().getBoundingClientRect().right)
    expect(box.top).toBeGreaterThan(members[members.length - 1].getBoundingClientRect().bottom)
    expect(box.bottom).toBeLessThan(sky().querySelector('.gg-team-canvas-legend')!.getBoundingClientRect().top)
  } finally { style.setProperty('--text-scale', previous) }
})

async function phoneDepartments(departments: number) {
  const base = spied(), tree = await base.departments()
  const parent = tree.nodes.find(node => node.id === 'unit-dev')!
  const children = Array.from({ length: departments }, (_, i) => ({
    ...parent, id: 'child-' + i, name: 'Team ' + i, parent_id: parent.id, member_count: 6, direct_member_count: 6,
  }))
  const nodes = [{ ...parent, member_count: children.length * 6, direct_member_count: 0 }, ...children]
  const roster: TeamApi['roster'] = async input => {
    const data = await base.roster({ ...input, filter: { unit_ids: ['unit-mobile'] } })
    const rows = Array.from({ length: 6 }, (_, i) => ({ ...data.rows[0], id: input.filter.unit_ids![0] + i }))
    return { ...data, rows, total_count: rows.length }
  }
  return { ...base, roster, departments: async () => ({ ...tree, nodes, total: { ...tree.total, member_count: children.length * 6 } }) }
}

it.each(['settings', 'mobile'])('natural sky height keeps the first department clickable at 320 × 480 in %s', async host => {
  await page.viewport(320, 480)
  await i18n.changeLanguage('en')
  const style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  style.setProperty('--text-scale', '2')
  try {
    const settings = host === 'settings'
    await mount(await phoneDepartments(7), <div style={{ display: 'flex', height: settings ? 480 : 480 - 64 }}>
      {settings ? <SettingsPanel mobile inline initialSection="team" pane="detail" /> : <TeamMobilePage />}
    </div>)
    await userEvent.click(word('研发部'))
    await until('the first department settles', () => sky().querySelectorAll('[data-rest]').length === 7 && !sky().querySelector('[data-flying], .gg-team-sky-loading'))
    await settled()
    const canvas = sky(), bar = document.querySelector('.gg-team-mobile > .gg-team-phone-head')!.getBoundingClientRect()
    const button = canvas.querySelector<HTMLButtonElement>('.gg-team-sky-row > .gg-team-sky-word')!
    const box = button.getBoundingClientRect(), stage = canvas.getBoundingClientRect()
    expect(canvas.scrollTop).toBe(0)
    expect(box.top).toBeGreaterThanOrEqual(stage.top)
    expect(box.bottom).toBeLessThanOrEqual(bar.top)
    expect(stage.bottom).toBeLessThanOrEqual(bar.top)
    const x = box.left + box.width / 2, y = box.bottom - 1
    expect(document.elementFromPoint(x, y)?.closest('button')).toBe(button)
    // Target the viewport so the driver cannot scroll the button out from under the bar first.
    await userEvent.click(page.getByTestId('team-sky'), { position: { x: x - stage.left, y: y - stage.top } })
    expect(sky().dataset.focus).toBe('child-0')
  } finally { style.setProperty('--text-scale', previous) }
})

it.each([
  [320, 323, 1.5, 7], [320, 533, 1.5, 7], [320, 533, 2, 7], [320, 300, 2, 7], [360, 300, 2, 7],
  [320, 200, 2, 7], [320, 200, 2, 1], [375, 200, 2, 2], [320, 200, 1.5, 1],
])('keeps the last department visible on a %i × %i phone sky at scale %s with %i departments', async (width, height, scale, departments) => {
  await page.viewport(width, 778)
  await i18n.changeLanguage('en')
  const style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  style.setProperty('--text-scale', String(scale))
  try {
    await mount(await phoneDepartments(departments),
      <div style={{ display: 'flex', height: 778 }}><TeamMobilePage /></div>)
    sky().style.flex = '0 0 ' + height + 'px'
    await userEvent.click(word('研发部'))
    await until('all remainders are drawn', () => sky().querySelectorAll('[data-rest]').length === departments && !sky().querySelector('[data-flying]'))
    const canvas = sky(), stage = canvas.getBoundingClientRect()
    expect([canvas.clientWidth, canvas.clientHeight]).toEqual([width, height])
    const buttons = [...canvas.querySelectorAll<HTMLElement>('.gg-team-sky-row > .gg-team-sky-word')]
    const labels = [...canvas.querySelectorAll<HTMLElement>('[data-rest]')]
    expect(buttons).toHaveLength(departments)
    for (const label of labels) {
      expect(label.textContent).toBe('+6')
      expect(label.querySelector('[aria-label]')?.getAttribute('aria-label')).toBe('6 more people')
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
    }
    const legend = canvas.querySelector('.gg-team-canvas-legend')!
    const boxes = [canvas.querySelector('.gg-team-sky-focus')!, ...buttons, ...labels, legend].map(el => {
      const box = el.getBoundingClientRect()
      expect(box.left).toBeGreaterThanOrEqual(stage.left)
      expect(box.right).toBeLessThanOrEqual(stage.right)
      return box
    })
    for (const [i, box] of boxes.entries()) for (const other of boxes.slice(i + 1)) {
      expect(box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top).toBe(true)
    }
    for (const [i, button] of buttons.entries()) {
      button.scrollIntoView({ block: 'center' })
      const name = button.querySelector('strong')!, bounds = name.getBoundingClientRect()
      const digit = document.createRange()
      digit.selectNodeContents(name)
      digit.setStart(name.firstChild!, 'Team '.length)
      expect(digit.toString()).toBe(String(i))
      const ink = digit.getBoundingClientRect()
      expect(ink.width).toBeGreaterThan(0)
      expect(ink.left).toBeGreaterThanOrEqual(bounds.left)
      expect(ink.right).toBeLessThanOrEqual(bounds.right)
      expect(ink.top).toBeGreaterThanOrEqual(bounds.top)
      expect(ink.bottom).toBeLessThanOrEqual(bounds.bottom)
      const box = button.getBoundingClientRect(), x = box.left + box.width / 2
      for (const y of [box.top + 1, box.bottom - 1]) expect(document.elementFromPoint(x, y)?.closest('button')).toBe(button)
    }
    canvas.scrollTop = canvas.scrollHeight
    const teamBar = document.querySelector('.gg-team-mobile > .gg-team-phone-head')!
    expect(legend.getBoundingClientRect().bottom).toBeLessThanOrEqual(Math.min(stage.bottom, teamBar.getBoundingClientRect().top))
    const last = buttons.at(-1)!.getBoundingClientRect()
    expect(last.top).toBeGreaterThanOrEqual(stage.top)
    expect(last.bottom).toBeLessThan(legend.getBoundingClientRect().top)
    expect(last.left).toBeGreaterThanOrEqual(stage.left)
    expect(last.right).toBeLessThanOrEqual(stage.right)
    const index = height === 323 ? 0 : departments - 1
    if (height === 323) canvas.scrollTop = 0
    const target = buttons[index].getBoundingClientRect()
    await userEvent.click(page.getByRole('button', { name: new RegExp('^Team ' + index) }),
      { position: { x: Math.floor(target.width / 2), y: Math.floor(target.height) - 1 } })
    expect(sky().dataset.focus).toBe('child-' + index)
    expect(sky().scrollTop).toBe(0)
  } finally { style.setProperty('--text-scale', previous) }
})

it('draws the same sky on the phone under its own switch, without the path', async () => {
  await page.viewport(390, 844)
  await mount(spied(), <div className="gg-settings-body" data-team-settings style={{ display: 'flex', height: 844 }}><TeamMobilePage /></div>)
  await userEvent.click(word('研发部'))
  await until('the department is in view', () => sky().dataset.focus === 'unit-dev')
  expect(page.getByRole('navigation', { name: '组织图' }).elements()).toHaveLength(0)
  await userEvent.click(page.getByRole('tab', { name: '组织树', exact: true }))
  await until('the list is drawn', () => document.querySelector('.gg-team-organization-row') !== null)
})

it('shows the tree with sizes and leaders, and unfolds a department into its departments and people', async () => {
  await mountTree(spied())
  expect(names()).toEqual(['明川研究院', '设计组', '研发部', '未分组'].sort((a, b) => names().indexOf(a) - names().indexOf(b)))
  await expect.element(card('设计组').getByText('没有负责人')).toBeVisible()
  const canvas = document.querySelector('.gg-team-canvas')!.getBoundingClientRect()
  const root = card('明川研究院').element().getBoundingClientRect()
  expect(root.left - canvas.left).toBeLessThan(50)
  await expect.element(card('明川研究院').getByText('3 人，9 个智能体')).toBeVisible()
  await userEvent.click(card('研发部'))
  await expect.element(card('移动小队')).toBeVisible()
  await userEvent.click(card('移动小队'))
  await expect.element(card('林晓')).toBeVisible()
  await settled()
  await userEvent.click(card('研发部'))
  await until('everything under it is folded', () => !names().includes('移动小队') && !names().includes('林晓'))
  await userEvent.click(card('研发部'))
  await expect.element(card('移动小队')).toBeVisible()
  expect(names()).not.toContain('林晓')
})

it('sets and clears a leader from the people in the department', async () => {
  const api = spied()
  await mountTree(api)
  await menu('研发部', '设负责人')
  await userEvent.click(page.getByRole('button', { name: /^林晓/ }))
  await expect.element(card('研发部').getByText('负责人 林晓')).toBeVisible()
  await menu('研发部', '设负责人')
  await expect.element(page.getByRole('button', { name: /^林晓/ })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(page.getByRole('button', { name: '不设负责人', exact: true }))
  await expect.element(card('研发部').getByText('没有负责人')).toBeVisible()
  expect(api.changeDepartment.mock.calls.map(([command]) => command)).toEqual([
    { action: 'department.set_leader', payload: { unit_id: 'unit-dev', leader_member_id: 'member-lin' } },
    { action: 'department.set_leader', payload: { unit_id: 'unit-dev', leader_member_id: null } }])
})

it('scrolls through everyone a department can be led by, reading on as the end comes near', async () => {
  const base = spied(), one = (await base.roster({ tab: 'active', filter: {}, page: 1, pageSize: 1, viewer: 'superadmin' })).rows[0]
  const roster = vi.fn<TeamApi['roster']>(async input => {
    const data = await base.roster(input)
    if (input.directOnly || input.pageSize !== 50) return data
    const start = (input.page - 1) * 50, size = Math.min(50, 120 - start)
    return { ...data, rows: Array.from({ length: size }, (_, index) => ({ ...one, id: `lead-${start + index}`, name: `候选 ${start + index}`, unit_ids: ['unit-dev'] }) as typeof one),
      page: input.page, total_count: 120, has_next: start + size < 120 }
  })
  await mountTree({ ...base, roster })
  await menu('研发部', '设负责人')
  await expect.element(page.getByRole('button', { name: /^候选 0/ })).toBeVisible()
  expect(document.querySelector('.gg-team-leader-picker .gg-team-pagination')).toBeNull()
  const list = document.querySelector('.gg-team-leader-picker .gg-team-filter-options')!, found = () => list.querySelectorAll('button').length
  expect([found(), list.clientHeight]).toEqual([51, 350])
  for (const total of [101, 121]) { list.scrollTop = list.scrollHeight; await until(`${total} rows are listed`, () => found() === total) }
  await userEvent.click(page.getByRole('button', { name: /^候选 119/ }))
  await until('the last one is chosen', () => base.changeDepartment.mock.calls.length === 1)
  expect(base.changeDepartment.mock.calls[0][0]).toEqual({ action: 'department.set_leader', payload: { unit_id: 'unit-dev', leader_member_id: 'lead-119' } })
})

it('closes only the leader picker on Escape, not the panel behind it', async () => {
  const onClose = vi.fn()
  await mountTree(spied(), <TeamPanel onClose={onClose} />)
  await menu('研发部', '设负责人')
  await expect.element(page.getByRole('button', { name: /^林晓/ })).toBeVisible()
  await settled()
  await userEvent.keyboard('{Escape}')
  await until('the picker closes', () => document.querySelector('.gg-team-leader-picker') === null)
  expect(onClose).not.toHaveBeenCalled()
})

it('names a new department in its own card, keeps a refused name to correct, and drops it on Escape', async () => {
  const api = spied()
  await mountTree(api)
  await menu('研发部', '新建子部门')
  const field = page.getByRole('textbox', { name: '部门名' })
  await userEvent.fill(field, '移动小队'); await userEvent.keyboard('{Enter}')
  await expect.element(page.getByRole('alert').getByText('同一级已经有这个名字的部门。')).toBeVisible()
  await userEvent.fill(field, '桌面小队'); await userEvent.keyboard('{Enter}')
  await expect.element(card('桌面小队')).toBeVisible()
  await expect.element(field).not.toBeInTheDocument()
  await menu('桌面小队', '重命名')
  await userEvent.fill(field, '客户端小队'); await userEvent.keyboard('{Enter}')
  await expect.element(card('客户端小队')).toBeVisible()
  const calls = api.changeDepartment.mock.calls.length
  await menu('客户端小队', '新建子部门')
  await userEvent.fill(field, '不要了'); await userEvent.keyboard('{Escape}')
  await expect.element(field).not.toBeInTheDocument()
  expect(api.changeDepartment).toHaveBeenCalledTimes(calls)
  expect(document.querySelector('[data-testid=team-panel]')).not.toBeNull()
})

it('moves a department from its menu and says where its people go before deleting it', async () => {
  const api = spied()
  await mountTree(api)
  await userEvent.hover(card('设计组')); await userEvent.click(page.getByRole('button', { name: '管理设计组', exact: true }))
  await userEvent.click(page.getByRole('menuitem', { name: '移动到', exact: true }))
  await userEvent.click(page.getByRole('menuitem', { name: '研发部', exact: true }))
  await until('it is under the other department', () => document.querySelector('[data-card=unit-design]')?.getAttribute('aria-level') === '3')
  await settled()
  await menu('设计组', '删除部门')
  await expect.element(page.getByText('里面的 1 人挪到「研发部」。')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: '删除', exact: true }))
  await until('it is gone', () => !names().includes('设计组'))
  await expect.element(card('许澄')).toBeVisible()
  expect(api.changeDepartment.mock.calls.map(([command]) => command)).toEqual([
    { action: 'department.move', payload: { unit_id: 'unit-design', parent_id: 'unit-dev' } },
    { action: 'department.delete', payload: { unit_id: 'unit-design', reassign: { member_unit_id: 'unit-dev', agent_unit_id: 'unit-dev', child_parent_id: 'unit-dev' } } }])
})

it('drags one placement of a person to another department and leaves the rest of their departments alone', async () => {
  const api = spied()
  await mountTree(api)
  await userEvent.click(card('设计组'))
  await expect.element(card('许澄')).toBeVisible(); await settled()
  await userEvent.dragAndDrop(card('许澄'), card('研发部'))
  await until('the move is sent', () => api.assignMembers.mock.calls.length === 1)
  expect(api.assignMembers.mock.calls[0][0]).toEqual({ action: 'move', unit_id: 'unit-dev', from_unit_id: 'unit-design', member_ids: ['member-xu'] })
  await until('the card follows', () => document.querySelector('[data-card="unit-dev/member-xu"]') !== null)
  expect(document.querySelector('.gg-team-drawer')).toBeNull()
})

it('opens a person in the member drawer, and finds people, departments and agents by name', async () => {
  await mountTree(spied())
  const search = page.getByRole('searchbox', { name: '搜索成员、部门或智能体' })
  await userEvent.fill(search, '许澄')
  await expect.element(page.getByText('1 个人或部门，1 个智能体')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: /许澄的助手/ }))
  await expect.element(page.getByRole('complementary', { name: '许澄' }).getByText('xu@example.test')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('complementary', { name: '许澄' })).not.toBeInTheDocument()
  await userEvent.fill(search, '移动')
  await userEvent.click(page.getByRole('button', { name: /移动小队/ }))
  await expect.element(card('移动小队')).toHaveAttribute('aria-selected', 'true')
})

it('shows eight cards and opens the list of the rest in the roster, filtered to that department', async () => {
  const base = spied(), one = (await base.roster({ tab: 'active', filter: {}, page: 1, pageSize: 1, viewer: 'superadmin' })).rows[0]
  const roster = vi.fn<TeamApi['roster']>(async input => {
    const data = await base.roster(input)
    if (!input.directOnly || input.filter.unit_ids?.[0] !== 'unit-design') return data
    return { ...data, rows: Array.from({ length: 8 }, (_, index) => ({ ...one, id: `many-${index}`, name: `设计师 ${index}`, unit_ids: ['unit-design'] }) as typeof one), total_count: 1500, has_next: true, direct_agent_count: 12_021 }
  })
  await mountTree({ ...base, roster })
  await userEvent.click(card('设计组'))
  await expect.element(page.getByText('还有 1,493 人')).toBeVisible()
  await expect.element(page.getByText('1.2 万个智能体，点开看名单')).toBeVisible()
  expect(names().filter(name => name?.startsWith('设计师'))).toHaveLength(7)
  await settled()
  const stage = document.querySelector('.gg-team-canvas')!.getBoundingClientRect()
  const search = document.querySelector('.gg-team-organization-search')!.getBoundingClientRect()
  const legend = document.querySelector('.gg-team-canvas-legend')!.getBoundingClientRect()
  const column = [...document.querySelectorAll('[data-card^="unit-design/"]')]
  expect(column).toHaveLength(8)
  for (const card of column) {
    const box = card.getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(stage.left)
    expect(box.right).toBeLessThanOrEqual(stage.right)
    expect(box.top).toBeGreaterThanOrEqual(search.bottom)
    expect(box.bottom).toBeLessThanOrEqual(legend.top)
  }
  await userEvent.click(page.getByText('还有 1,493 人'))
  await expect.element(page.getByRole('button', { name: '部门筛选' })).toHaveTextContent('设计组')
  await until('the roster asked for that department', () => roster.mock.calls.some(([input]) => !input.directOnly && input.filter.unit_ids?.[0] === 'unit-design' && input.pageSize === 10))
})

it('gives a member the same tree without any command', async () => {
  const api = spied('member')
  await mountTree(api)
  await userEvent.click(card('设计组'))
  await expect.element(card('许澄')).toBeVisible()
  expect(page.getByRole('button', { name: /^管理/ }).elements()).toHaveLength(0)
})

it('keeps an administrator off the top level until the team allows it', async () => {
  await mountTree(spied('admin'))
  expect(page.getByRole('button', { name: '管理明川研究院', exact: true }).elements()).toHaveLength(0)
  await userEvent.click(card('研发部')); await settled()
  await userEvent.hover(card('移动小队')); await userEvent.click(page.getByRole('button', { name: '管理移动小队', exact: true }))
  await userEvent.click(page.getByRole('menuitem', { name: '移动到', exact: true }))
  await expect.element(page.getByRole('menuitem', { name: '设计组', exact: true })).toBeVisible()
  expect(page.getByRole('menuitem', { name: '团队最上层', exact: true }).elements()).toHaveLength(0)
})

it('lists the same organization on the phone with the same commands', async () => {
  await page.viewport(390, 844)
  const api = spied()
  await mountTree(api, <TeamMobilePage />)
  await userEvent.click(page.getByRole('button', { name: '设计组', exact: true }))
  await expect.element(page.getByRole('button', { name: /^许澄/ })).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: '管理设计组', exact: true }))
  await userEvent.click(page.getByRole('button', { name: '设负责人', exact: true }))
  await userEvent.click(page.getByRole('dialog', { name: '「设计组」的负责人' }).getByRole('button', { name: /^许澄/ }))
  await expect.element(page.getByText('负责人 许澄')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: '管理设计组', exact: true }))
  await userEvent.click(page.getByRole('button', { name: '改名', exact: true }))
  await userEvent.fill(page.getByRole('textbox', { name: '部门名' }), '设计中心')
  await userEvent.click(page.getByRole('button', { name: '保存', exact: true }))
  await expect.element(page.getByRole('button', { name: '设计中心', exact: true })).toBeVisible()
  expect(api.changeDepartment.mock.calls.map(([command]) => command.action)).toEqual(['department.set_leader', 'department.rename'])
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
})

it('keeps long English department totals, a role and the agent summary on a narrow phone', async () => {
  await page.viewport(375, 812)
  await i18n.changeLanguage('en')
  const style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  const name = 'International Commercialization & Strategic Partnerships'
  const base = mockTeamApi('superadmin'), tree = await base.departments()
  const design = tree.nodes.find(node => node.id === 'unit-design')!
  design.name = name
  design.member_count = 10_234
  const roster: TeamApi['roster'] = async input => {
    const data = await base.roster(input)
    return { ...data, rows: data.rows.map(person => person.state === 'active' && person.id === 'member-xu'
      ? { ...person, name: 'Alexandria Montgomery', role: 'superadmin', agents: { agent_count: 11, working: 3, waiting: 1, idle: 7 } } : person) }
  }
  style.setProperty('--text-scale', '1.25')
  try {
    await mount({ ...base, departments: async () => tree, roster }, <div style={{ display: 'flex', height: 812 }}><TeamMobilePage /></div>)
    const count = page.getByText('10,234 people', { exact: true })
    await expect.element(count).toBeVisible()
    expect(count.element().scrollWidth).toBeLessThanOrEqual(count.element().clientWidth + 1)
    await userEvent.click(page.getByRole('tab', { name: 'Tree', exact: true }))
    await userEvent.click(page.getByRole('button', { name, exact: true }))
    const person = page.getByRole('button', { name: /^Alexandria Montgomery/ })
    await expect.element(person).toBeVisible()
    const label = person.element().querySelector('strong')!, canvas = document.createElement('canvas').getContext('2d')!
    canvas.font = getComputedStyle(label).font
    expect(label.clientWidth).toBeGreaterThanOrEqual(canvas.measureText('Alex…').width)
    const optional = person.element().querySelector('.gg-team-phone-breakdown')!
    const leader = page.getByRole('button', { name, exact: true }).element().querySelector('.gg-team-branch-name small')!
    for (const detail of [optional, leader]) {
      expect(getComputedStyle(detail.parentElement!).overflow).toBe('clip')
      expect(detail.getBoundingClientRect().top).toBeGreaterThanOrEqual(detail.parentElement!.getBoundingClientRect().bottom)
    }
    const tag = person.element().querySelector('.gg-team-role')!.getBoundingClientRect()
    const summary = person.getByText('11 agents', { exact: true }).element().getBoundingClientRect()
    expect(tag.right).toBeLessThanOrEqual(summary.left)
    expect(summary.right).toBeLessThanOrEqual(person.element().getBoundingClientRect().right + 1)
    expect(Math.abs(tag.top + tag.height / 2 - summary.top - summary.height / 2)).toBeLessThan(5)
    await page.viewport(430, 812)
    expect(optional.getBoundingClientRect().bottom).toBeLessThanOrEqual(optional.parentElement!.getBoundingClientRect().bottom)
    expect(label.clientWidth).toBeGreaterThanOrEqual(canvas.measureText('Alex…').width)
    await page.viewport(375, 812)
    await userEvent.click(page.getByRole('button', { name: 'Other pages', exact: true }))
    await userEvent.click(page.getByRole('button', { name: 'Members', exact: true }))
    await expect.element(page.getByText(/…, 11 agents$/)).toBeVisible()
  } finally { style.setProperty('--text-scale', previous) }
})

it('keeps the leader name and department visible side by side at the larger phone text size', async () => {
  await page.viewport(375, 812)
  await i18n.changeLanguage('en')
  const style = document.documentElement.style, previous = style.getPropertyValue('--text-scale')
  const name = 'International Commercialization & Strategic Partnerships'
  const api = spied()
  await api.changeDepartment({ action: 'department.rename', payload: { unit_id: 'unit-design', name } }, 1, 'rename')
  style.setProperty('--text-scale', '1.25')
  try {
    await mount(api, <TeamMobilePage />)
    await userEvent.click(page.getByRole('tab', { name: 'Tree', exact: true }))
    await userEvent.click(page.getByRole('button', { name: `Manage ${name}`, exact: true }))
    await userEvent.click(page.getByRole('button', { name: 'Set leader', exact: true }))
    const dialog = page.getByRole('dialog', { name: `Leader of ${name}` })
    await expect.element(dialog.getByRole('button', { name: /^许澄/ })).toBeVisible()
    if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/5134-phone-leader.png' })
    const row = dialog.getByRole('button', { name: /^许澄/ }).element()
    const person = row.querySelector('span')!, unit = row.querySelector('small')!
    expect(person.clientWidth).toBeGreaterThan(unit.clientWidth)
    expect(unit.clientWidth).toBeGreaterThan(0)
    expect(unit.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right)
    const title = dialog.element().querySelector('h3')!, css = getComputedStyle(title)
    expect(title.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)).toBeLessThanOrEqual(2 * parseFloat(css.lineHeight))
  } finally { style.setProperty('--text-scale', previous) }
})

it('opens the other pages from the team at the foot of the phone, and goes back to the organization', async () => {
  await page.viewport(390, 844)
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi('admin')
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><div style={{ display: 'flex', height: 844 }}><SettingsPanel mobile inline initialSection="team" pane="detail" /></div></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the organization is drawn', () => document.querySelector('[data-section=organization]') !== null)
  const title = () => document.querySelector('.gg-pane-title')?.textContent, foot = () => document.querySelector<HTMLElement>('.gg-team-mobile > .gg-team-phone-head')
  expect(title()).toBe('明川研究院')
  expect(foot()?.textContent).toBe('明明川研究院3 位成员')
  const at = foot()!.getBoundingClientRect()
  expect(at.bottom).toBe(844)
  for (const [type, y] of [['pointerdown', at.top + 40], ['pointermove', at.top], ['pointerup', at.top]] as const) {
    foot()!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, clientX: 200, clientY: y }))
  }
  await until('pulling it up opens the pages', () => document.querySelector('.gg-team-phone-pages') !== null)
  expect([...document.querySelectorAll('.gg-team-phone-pages section > button')].map(button => button.textContent)).toEqual(['成员', '积分与用量', '我的用量', '团队信息'])
  await userEvent.click(page.getByRole('button', { name: '成员', exact: true }))
  await until('the roster has its own title', () => title() === '成员')
  expect(foot()).toBeNull()
  pressBack()
  await until('back is the organization', () => title() === '明川研究院' && foot() !== null)
})
