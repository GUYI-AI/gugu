import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { i18n } from '@/i18n'
import { pressBack } from '@/components/ui/sheetStack'
import { TeamPage } from '@/features/team/TeamPage'
import { orgDepartments, workspaceScope } from '@/features/team/teamWorkspaceApi'
import { TeamAccessGate, TeamProvider } from '@/features/team/context'
import { mockTeamApi, teamApiDouble, teamContext, teamUser } from '../../../../../../../tests/fixtures/teamEdition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/lib/stores/app-state'

const rpc = vi.hoisted(() => vi.fn<(name: string, args: Record<string, unknown>) => unknown>())
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
vi.mock('@/lib/supabase', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/supabase')>()
  return { ...original, getCurrentAuthUserId: async () => 'team-person-lin',
    dataClient: new Proxy(original.dataClient, { get(target, key, receiver) {
      if (key === 'rpc') return (name: string, args: Record<string, unknown>) => {
        const promise = Promise.resolve(rpc(name, args))
        return Object.assign(promise, { abortSignal: () => promise })
      }
      return Reflect.get(target, key, receiver)
    } }) }
})
let harness: ReturnType<typeof createReactHarness>
afterEach(() => harness?.cleanup())

const flows = {
  'zh-CN': {
    width: 390, recent: '近期活动', launcher: '部门筛选：所有部门', rootName: '研发部', branchName: '发布组', leafName: '回归测试',
    browseRoot: '查看「研发部」的子部门', filterRoot: '按「研发部」筛选', browseBranch: '查看「发布组」的子部门',
    filterBranch: '按「发布组」筛选', chooseLeaf: '按「回归测试」筛选', branchHeader: '当前层级：发布组',
    back: '返回到研发部', retry: '重试', next: '下一页', result: '部门筛选：回归测试',
    unknownName: '孵化组', browseUnknown: '查看「孵化组」的子部门', filterUnknown: '按「孵化组」筛选', unknownResult: '部门筛选：孵化组',
    inspectSearch: '查看「发布组」的组织路径（本页第 1 项）', orgSearch: '按名称开头搜索整个组织', findBranch: '发布', searchResults: '组织内的搜索结果',
    clearSearch: '清除查找', backSearch: '返回搜索结果', firstRow: '按「Division 00」筛选',
    empty: '当前范围没有符合条件的部门。', branchResult: '部门筛选：发布组',
  },
  'en-US': {
    width: 1440, recent: 'Recent activity', launcher: 'Department filter: All departments', rootName: 'Engineering', branchName: 'Release',
    leafName: 'Regression Tests', browseRoot: 'Browse subdepartments of Engineering', filterRoot: 'Filter by Engineering',
    browseBranch: 'Browse subdepartments of Release', filterBranch: 'Filter by Release', chooseLeaf: 'Filter by Regression Tests',
    branchHeader: 'Current level: Release', back: 'Back to Engineering', retry: 'Retry', next: 'Next',
    result: 'Department filter: Regression Tests',
    unknownName: 'Incubator', browseUnknown: 'Browse subdepartments of Incubator', filterUnknown: 'Filter by Incubator', unknownResult: 'Department filter: Incubator',
    inspectSearch: 'View the organization path for Release (result 1 on this page)', orgSearch: 'Search the organization by department name prefix', findBranch: 'Release', searchResults: 'Org-wide search results',
    clearSearch: 'Clear search', backSearch: 'Back to search results', firstRow: 'Filter by Division 00',
    empty: 'No departments match this scope.', branchResult: 'Department filter: Release',
  },
}
async function activate(name: string) {
  const button = page.getByRole('button', { name, exact: true })
  await expect.element(button).toBeVisible()
  ;(button.element() as HTMLButtonElement).focus()
  await userEvent.keyboard('{Enter}')
}
function seedFlow(ui: (typeof flows)[keyof typeof flows]) {
  const root = { id: 'team-engineering', parent_id: null, name: ui.rootName, has_children: true }
  const branch = { id: 'team-release', parent_id: root.id, name: ui.branchName, has_children: true }
  const leaf = { id: 'team-regression', parent_id: branch.id, name: ui.leafName, has_children: false }
  const unknown = { id: 'team-incubator', parent_id: null, name: ui.unknownName }
  const firstPage = Array.from({ length: 50 }, (_, i) => ({
    id: 'unit-' + i, parent_id: root.id, name: 'Division ' + String(i).padStart(2, '0'), has_children: false,
  }))
  let once = true
  rpc.mockReset()
  rpc.mockImplementation((name, args) => {
    const metadata = { version: 1, revision: 1, team_id: 'team-ming', next_cursor: null }
    const units = (rows: unknown[], next: string | null = null) => ({ data: { ...metadata, rows, next_cursor: next }, error: null })
    if (name === 'team_agent_activity_overview') return { data: { ...metadata, days: 7, source: 'recent_shared_posts', rows: [] }, error: null }
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === branch.id) return units([root, branch])
    if (name !== 'team_org_page' || args.p_view !== 'units') throw new Error(name + ' was not expected')
    if (args.p_query) return units(args.p_query === ui.findBranch ? [branch] : [])
    if (args.p_container_id === root.id) return args.p_after === 'eng-page-two' ? units([branch]) : units(firstPage, 'eng-page-two')
    if (args.p_container_id === branch.id) {
      if (once) { once = false; return { data: null, error: { code: 'NETWORK_UNAVAILABLE', message: 'Normal fixture transport failure' } } }
      return units([leaf])
    }
    return units(args.p_container_id === null ? [root, unknown] : [])
  })
  return { root, branch, leaf, unknown }
}

it.each(['zh-CN', 'en-US'] as const)('keeps the exact department chooser cursor and focus through back, retry and leaf selection (%s)', async locale => {
  const ui = flows[locale], ids = seedFlow(ui)
  await page.viewport(ui.width, 900)
  await i18n.changeLanguage(locale)
  teamApiDouble.current = mockTeamApi('member')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:absolute;inset:0;display:flex;align-items:stretch'
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  const tab = page.getByRole('tab', { name: ui.recent, exact: true })
  await expect.element(tab).toBeVisible()
  ;(tab.element() as HTMLElement).focus()
  await userEvent.keyboard('{Enter}')
  await activate(ui.launcher)
  await expect.element(page.getByRole('button', { name: ui.filterRoot, exact: true })).toBeVisible()
  await activate(ui.browseRoot)
  await activate(ui.next)
  await expect.element(page.getByRole('button', { name: ui.filterBranch, exact: true })).toBeVisible()
  await activate(ui.browseBranch)
  const heading = page.getByRole('heading', { name: ui.branchHeader, exact: true })
  await expect.element(heading).toHaveFocus()
  await activate(ui.retry)
  await expect.element(heading).toHaveFocus()
  await expect.element(page.getByRole('button', { name: ui.chooseLeaf, exact: true })).toBeVisible()

  if (locale === 'zh-CN') await act(async () => pressBack())
  else await activate(ui.back)
  const restored = page.getByRole('button', { name: ui.browseBranch, exact: true })
  await expect.element(restored).toHaveFocus()
  const rootPageRequests = () => rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_container_id === ids.root.id)
    .map(([, args]) => [args.p_after, args.p_expected_revision])
  expect(rootPageRequests()[0]).toEqual([null, null])
  expect(rootPageRequests().filter(([cursor]) => cursor === null)).toHaveLength(1)
  expect(rootPageRequests().filter(([cursor]) => cursor === 'eng-page-two').every(([, expected]) => expected === 1)).toBe(true)

  if (locale === 'zh-CN') {
    const beforeSearch = rootPageRequests().length
    await page.getByRole('searchbox', { name: ui.orgSearch, exact: true }).fill(ui.findBranch)
    await expect.element(page.getByRole('heading', { name: ui.searchResults, exact: true })).toBeVisible()
    const searchHit = page.getByRole('button', { name: ui.inspectSearch, exact: true })
    await expect.element(searchHit).toBeVisible()
    const searchRequests = rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_query === ui.findBranch)
    expect(searchRequests.map(([, args]) => [args.p_container_id, args.p_after, args.p_expected_revision])).toEqual([[null, null, null]])
    // Search is org-wide, even while a level is open; browsing a hit offers a truthful Back label.
    await activate(ui.inspectSearch)
    await activate(ui.backSearch)
    await expect.element(searchHit).toHaveFocus()
    await activate(ui.clearSearch)
    await expect.element(page.getByRole('button', { name: ui.firstRow, exact: true })).toBeVisible()
    expect(rootPageRequests().slice(beforeSearch).every(([cursor, revision]) => cursor === null && revision === null)).toBe(true)
    await activate(ui.next)
    ;(restored.element() as HTMLElement).focus()
  }

  await userEvent.keyboard('{Enter}') // direct continuation from the actually restored branch button
  await activate(ui.chooseLeaf)
  await expect.element(page.getByRole('button', { name: ui.result, exact: true })).toHaveFocus()
  await until('activity receives exactly the selected leaf filter', () => rpc.mock.calls.some(([name, args]) =>
    name === 'team_agent_activity_overview' && args.p_unit_id === ids.leaf.id))
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_container_id === ids.leaf.id)).toHaveLength(0)
})

it.each(['zh-CN', 'en-US'] as const)('offers real branch selection separately from browsing uncertain children (%s)', async locale => {
  const ui = flows[locale], ids = seedFlow(ui)
  await page.viewport(ui.width, 900)
  await i18n.changeLanguage(locale)
  teamApiDouble.current = mockTeamApi('member')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:absolute;inset:0;display:flex;align-items:stretch'
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  const tab = page.getByRole('tab', { name: ui.recent, exact: true })
  await expect.element(tab).toBeVisible()
  ;(tab.element() as HTMLElement).focus()
  await userEvent.keyboard('{Enter}')
  await activate(ui.launcher)
  const browseUnknown = page.getByRole('button', { name: ui.browseUnknown, exact: true })
  await expect.element(browseUnknown).toBeVisible()
  expect(browseUnknown.element().querySelectorAll('svg')).toHaveLength(2) // folder and disclosed branch affordance
  await activate(ui.browseUnknown)
  await expect.element(page.getByText(ui.empty, { exact: true })).toBeVisible()
  await act(async () => pressBack())
  await expect.element(browseUnknown).toHaveFocus()
  await act(async () => pressBack())
  await expect.element(page.getByRole('button', { name: ui.launcher, exact: true })).toHaveFocus()
  await activate(ui.launcher)

  await activate(ui.filterUnknown)
  await expect.element(page.getByRole('button', { name: ui.unknownResult, exact: true })).toHaveFocus()
  await until('unknown child presence does not prevent applying its scope', () => rpc.mock.calls.some(([name, args]) =>
    name === 'team_agent_activity_overview' && args.p_unit_id === ids.unknown.id))
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_container_id === ids.unknown.id)).toHaveLength(1)

  await activate(ui.unknownResult)
  await activate(ui.browseRoot)
  await activate(ui.next)
  await activate(ui.filterBranch)
  await expect.element(page.getByRole('button', { name: ui.branchResult, exact: true })).toHaveFocus()
  await until('branch can be applied directly, without visiting its children', () => rpc.mock.calls.some(([name, args]) =>
    name === 'team_agent_activity_overview' && args.p_unit_id === ids.branch.id))
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_container_id === ids.branch.id)).toHaveLength(0)
})

type ProofLocale = 'zh-CN' | 'en-US'
const proofUi = {
  'zh-CN': {
    name: '测试', code: '联调', qa: '研发', product: '产品', head: '核对组织路径', expand: '查看部门 ID',
    apply: '按此部门筛选：产品 › 测试', result: '部门筛选：测试', next: '下一页',
    inspect: (index: number) => '查看「测试」的组织路径（本页第 ' + index + ' 项）',
  },
  'en-US': {
    name: 'Testing', code: 'Shipping', qa: 'Engineering', product: 'Product', head: 'Verify organization path', expand: 'View department ID',
    apply: 'Filter by this department: Product › Testing', result: 'Department filter: Testing', next: 'Next',
    inspect: (index: number) => 'View the organization path for Testing (result ' + index + ' on this page)',
  },
}

function makeDelay() {
  let resolve: (data: unknown) => void = () => undefined
  const promise = new Promise<unknown>(done => { resolve = done })
  return { promise, resolve }
}

function seedProof(locale: ProofLocale) {
  const ui = proofUi[locale]
  const qa = { id: 'qa-team', name: ui.qa, parent_id: null, has_children: true }
  const product = { id: 'product-team', name: ui.product, parent_id: null, has_children: true }
  const qaTest = { id: 'qa-testing', name: ui.name, parent_id: qa.id, has_children: false }
  const productTest = { id: 'product-testing', name: ui.name, parent_id: product.id, has_children: false }
  const pageOne = Array.from({ length: 50 }, (_, index) => ({ ...qaTest, id: 'alpha-' + index, name: ui.name + ' ' + index }))
  const pageTwo = [...Array.from({ length: 38 }, (_, index) => ({ ...qaTest, id: 'beta-' + index, name: ui.name + ' ' + (50 + index) })), qaTest, productTest]
  let revision = 6
  const reply = (rows: unknown[], next: string | null = null) => ({ data: { version: 1, revision, team_id: 'team-ming', rows, next_cursor: next }, error: null })
  const controls: ReturnType<typeof makeDelay>[] = []
  let shouldHold = false
  let oldPageHasNext = false
  let heldUnits: ReturnType<typeof makeDelay> | undefined
  rpc.mockReset()
  rpc.mockImplementation((name, args) => {
    if (name === 'team_agent_activity_overview') return { data: { ...reply([]).data, days: 7, source: 'recent_shared_posts' }, error: null }
    if (name !== 'team_org_page') throw new Error('Unexpected fixture RPC: ' + name)
    if (args.p_view === 'path') {
      if (shouldHold) {
        const control = makeDelay()
        controls.push(control)
        return control.promise
      }
      return reply(args.p_container_id === qaTest.id ? [qa, qaTest] : [product, productTest])
    }
    if (args.p_query === ui.name) {
      if (heldUnits) {
        const held = heldUnits
        heldUnits = undefined
        return held.promise
      }
      if (revision > 6) return args.p_after === 'proof-r7-page-two' ? reply([qaTest]) : reply([productTest], 'proof-r7-page-two')
      if (args.p_after === 'proof-page-two') return reply(pageTwo, oldPageHasNext ? 'proof-old-page-three' : null)
      return reply(pageOne, 'proof-page-two')
    }
    return reply(args.p_query ? [] : [qa, product])
  })
  const paths = () => rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_view === 'path')
  const pages = () => rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_view === 'units')
  return { qa, product, qaTest, productTest, controls, reply, paths, pages, pageTwo,
    hold: () => { shouldHold = true },
    holdNextUnits: () => { heldUnits = makeDelay(); return heldUnits },
    replaceSearchAtNextRevision: () => { revision = 7 },
    includeOldNext: () => { oldPageHasNext = true },
  }
}

async function openProof(locale: ProofLocale) {
  const ui = flows[locale]
  await page.viewport(ui.width, 850)
  await i18n.changeLanguage(locale)
  teamApiDouble.current = mockTeamApi('member')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:absolute;inset:0;display:flex;align-items:stretch'
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  const tab = page.getByRole('tab', { name: ui.recent, exact: true })
  await expect.element(tab).toBeVisible()
  ;(tab.element() as HTMLElement).focus()
  await userEvent.keyboard('{Enter}')
  await activate(ui.launcher)
  const search = page.getByRole('searchbox', { name: ui.orgSearch, exact: true })
  await search.fill(' ' + proofUi[locale].name + ' ')
  await activate(ui.next)
  return search
}

it.each(['zh-CN', 'en-US'] as const)('disambiguates same-name departments by a fresh path and applies its exact ID (%s)', async locale => {
  const ui = proofUi[locale], data = seedProof(locale)
  const search = await openProof(locale)
  const first = page.getByRole('button', { name: ui.inspect(39), exact: true })
  const second = page.getByRole('button', { name: ui.inspect(40), exact: true })
  await expect.element(first).toBeVisible()
  expect(data.paths()).toHaveLength(0)
  expect(data.pages().filter(([, args]) => args.p_query === ui.name).map(([, args]) => [args.p_after, args.p_expected_revision]))
    .toEqual([[null, null], ['proof-page-two', 6]])
  const owner = first.element().closest<HTMLElement>('.gg-team-dialog')!
  const input = search.element() as HTMLInputElement
  const trigger = first.element() as HTMLElement
  trigger.focus()
  const priorScroll = owner.scrollTop
  expect(priorScroll).toBeGreaterThan(100)
  await userEvent.keyboard('{Enter}')
  const head = page.getByRole('heading', { name: ui.head, exact: true })
  await expect.element(head).toHaveFocus()
  expect(input.isConnected).toBe(true)
  expect(input.closest('[inert]')).not.toBeNull()
  expect(input.getClientRects()).toHaveLength(0)
  expect(owner.scrollTop).toBeLessThan(priorScroll)
  await expect.element(page.getByText(ui.qa, { exact: true })).toBeVisible()
  await activate(ui.expand)
  await expect.element(page.getByText(data.qaTest.id, { exact: true })).toBeVisible()
  if (locale === 'zh-CN') await act(async () => pressBack())
  else await activate(flows[locale].backSearch)
  await expect.element(first).toHaveFocus()
  await expect.element(search).toHaveValue(' ' + ui.name + ' ')
  expect(owner.scrollTop).toBeCloseTo(priorScroll, 0)
  expect(data.paths()).toHaveLength(1)
  expect(data.pages().filter(([, args]) => args.p_query === ui.name)).toHaveLength(2)
  await expect.element(second).toBeVisible()
  await activate(ui.inspect(40))
  await expect.element(page.getByText(ui.product, { exact: true })).toBeVisible()
  await activate(ui.expand)
  await expect.element(page.getByText(data.productTest.id, { exact: true })).toBeVisible()
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_agent_activity_overview' && args.p_unit_id)).toHaveLength(0)
  await activate(ui.apply)
  await expect.element(page.getByRole('button', { name: ui.result, exact: true })).toHaveFocus()
  await until('only the explicitly verified product ID is applied', () => rpc.mock.calls.some(([name, args]) =>
    name === 'team_agent_activity_overview' && args.p_unit_id === data.productTest.id))
  expect(data.paths().map(([, args]) => [args.p_container_id, args.p_expected_revision, args.p_after]))
    .toEqual([[data.qaTest.id, 6, null], [data.productTest.id, 6, null]])
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_agent_activity_overview' && args.p_unit_id).map(([, args]) => args.p_unit_id))
    .toEqual([data.productTest.id])
})

it('keeps opening and retry single-flight within the same event batch and ignores a prior result', async () => {
  const locale = 'en-US', ui = proofUi[locale], data = seedProof(locale)
  data.hold()
  await openProof(locale)
  const first = page.getByRole('button', { name: ui.inspect(39), exact: true })
  await expect.element(first).toBeVisible()
  const trigger = first.element() as HTMLButtonElement
  await act(async () => { trigger.click(); trigger.click() })
  await until('one first request', () => data.paths().length === 1)
  expect(data.controls).toHaveLength(1)
  await act(async () => { data.controls[0]!.resolve({ data: null, error: { code: 'OFFLINE', message: 'Routine fixture failure' } }) })
  const retry = page.getByRole('button', { name: flows[locale].retry, exact: true })
  await expect.element(retry).toBeVisible()
  const retryButton = retry.element() as HTMLButtonElement
  await act(async () => { retryButton.click(); retryButton.click() })
  await until('one retry request', () => data.paths().length === 2)
  expect(data.controls).toHaveLength(2)
  await activate(flows[locale].backSearch)
  await expect.element(first).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await until('new explicit open makes one additional request', () => data.paths().length === 3)
  await act(async () => { data.controls[1]!.resolve(data.reply([data.qa, data.qaTest])) })
  expect(data.paths()).toHaveLength(3)
  await expect.element(page.getByRole('button', { name: /Filter by this department/ })).not.toBeInTheDocument()
  await act(async () => { data.controls[2]!.resolve(data.reply([data.qa, data.qaTest])) })
  await expect.element(page.getByRole('button', { name: /Filter by this department/ })).toBeVisible()
})

it('cannot inspect an old result while the debounce or an IME composition is unsettled', async () => {
  const locale = 'zh-CN', ui = proofUi[locale], data = seedProof(locale)
  const search = await openProof(locale)
  const old = page.getByRole('button', { name: ui.inspect(39), exact: true })
  await expect.element(old).toBeVisible()
  const button = old.element() as HTMLButtonElement
  const input = search.element() as HTMLInputElement
  const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setInput.call(input, ui.code)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    button.click()
  })
  expect(data.paths()).toHaveLength(0)
  await search.fill(ui.name)
  await expect.element(old).toBeVisible()
  const oldCount = data.pages().length
  await act(async () => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    setInput.call(input, ui.code)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    button.click()
    await new Promise(resolve => setTimeout(resolve, 275)) // deliberately spans the production 240ms debounce
    button.click()
  })
  expect(data.paths()).toHaveLength(0)
  expect(data.pages()).toHaveLength(oldCount)
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: ui.code })) })
  await until('committed Chinese prefix sends first-page request', () => data.pages().some(([, args]) => args.p_query === ui.code && args.p_after === null))
  expect(data.paths()).toHaveLength(0)
})

it('keeps a server-obsolete search page non-actionable after Back until the user refreshes', async () => {
  const locale = 'zh-CN', ui = proofUi[locale], data = seedProof(locale)
  data.hold()
  data.includeOldNext()
  const search = await openProof(locale)
  const obsoleteRow = page.getByRole('button', { name: ui.inspect(39), exact: true })
  await expect.element(obsoleteRow).toBeVisible()
  const previous = page.getByRole('button', { name: '上一页', exact: true })
  const next = page.getByRole('button', { name: '下一页', exact: true })
  await expect.element(previous).toBeEnabled()
  await expect.element(next).toBeEnabled()
  const trigger = obsoleteRow.element() as HTMLButtonElement
  const dialog = trigger.closest<HTMLElement>('.gg-team-dialog')!
  trigger.focus()
  const priorScroll = dialog.scrollTop
  expect(priorScroll).toBeGreaterThan(100)
  await userEvent.keyboard('{Enter}')
  await until('one original path request', () => data.paths().length === 1)
  await act(async () => { data.controls[0]!.resolve({ data: null, error: { code: 'PGRST', hint: 'version_conflict', message: 'Organization moved' } }) })
  const refresh = '刷新搜索结果'
  await expect.element(page.getByRole('button', { name: refresh, exact: true })).toBeVisible()
  await activate(flows[locale].backSearch)
  await expect.element(page.getByRole('heading', { name: flows[locale].searchResults, exact: true })).toHaveFocus()
  await expect.element(search).toHaveValue(' ' + ui.name + ' ')
  await expect.element(obsoleteRow).toBeDisabled()
  expect(dialog.scrollTop).toBeCloseTo(priorScroll, 0)
  const priorUnits = data.pages().length
  await expect.element(previous).toBeDisabled()
  await expect.element(next).toBeDisabled()
  await expect.element(page.getByText('第 2 页', { exact: true })).toBeVisible()
  await act(async () => {
    for (const button of [trigger, previous.element(), next.element()]) {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
  })
  expect(data.paths()).toHaveLength(1)
  expect(data.pages()).toHaveLength(priorUnits)
  data.replaceSearchAtNextRevision()
  await activate(refresh)
  const newRow = page.getByRole('button', { name: ui.inspect(1), exact: true })
  await expect.element(newRow).toBeEnabled()
  await expect.element(search).toHaveValue(' ' + ui.name + ' ')
  expect(data.pages().slice(priorUnits).map(([, args]) => [args.p_query, args.p_after, args.p_expected_revision]))
    .toEqual([[ui.name, null, null]])
  await expect.element(next).toBeEnabled()
  await activate('下一页')
  await expect.element(page.getByText('第 2 页', { exact: true })).toBeVisible()
  await expect.element(previous).toBeEnabled()
  expect(data.pages().slice(priorUnits).some(([, args]) => args.p_after === 'proof-r7-page-two' && args.p_expected_revision === 7)).toBe(true)
  await activate('上一页')
  await expect.element(page.getByText('第 1 页', { exact: true })).toBeVisible()
  await activate(ui.inspect(1))
  await until('one new exact read for the refreshed result', () => data.paths().length === 2)
  expect(data.paths()[1]![1]).toMatchObject({ p_container_id: data.productTest.id, p_expected_revision: 7 })
  await act(async () => { data.controls[1]!.resolve(data.reply([data.product, data.productTest])) })
  await activate(ui.apply)
  await until('only the refreshed ID is applied', () => rpc.mock.calls.some(([name, args]) =>
    name === 'team_agent_activity_overview' && args.p_unit_id === data.productTest.id))
})

it('parks focus when a held revalidation removes Confirm, while leaving focus on Back alone', async () => {
  const locale = 'en-US', ui = proofUi[locale], data = seedProof(locale)
  await openProof(locale)
  await activate(ui.inspect(40))
  const confirm = page.getByRole('button', { name: ui.apply, exact: true })
  await expect.element(confirm).toBeVisible()
  const button = confirm.element() as HTMLElement
  button.focus()
  await expect.element(confirm).toHaveFocus()

  const head = page.getByRole('heading', { name: ui.head, exact: true })
  const args = [...workspaceScope(teamContext()), 'units', null, ui.name, 6, 'proof-page-two'] as const
  const first = data.holdNextUnits()
  let completed: Promise<unknown> | undefined
  await act(async () => { completed = orgDepartments.refresh(...args) })
  await expect.element(head).toHaveFocus()
  expect(button.isConnected).toBe(false)
  await act(async () => { first.resolve(data.reply(data.pageTwo)); await completed })
  await expect.element(confirm).toBeVisible()
  await expect.element(head).toHaveFocus()

  const back = page.getByRole('button', { name: flows[locale].backSearch, exact: true })
  ;(back.element() as HTMLElement).focus()
  await expect.element(back).toHaveFocus()
  const second = data.holdNextUnits()
  await act(async () => { completed = orgDepartments.refresh(...args) })
  await expect.element(back).toHaveFocus()
  await act(async () => {
    second.resolve({ data: null, error: { code: 'PGRST', hint: 'version_conflict', message: 'Organization moved' } })
    await completed
  })
  await expect.element(page.getByRole('button', { name: 'Refresh search results', exact: true })).toBeVisible()
  await expect.element(back).toHaveFocus()
  expect(data.paths()).toHaveLength(1)
  expect(rpc.mock.calls.filter(([name, args]) => name === 'team_agent_activity_overview' && args.p_unit_id)).toHaveLength(0)
})
