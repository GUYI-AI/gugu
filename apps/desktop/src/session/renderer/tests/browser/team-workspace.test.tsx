import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { OPEN_LINK_TARGET, type LinkNavigation } from '@/lib/guguLinks'
import { TeamPage } from '@/features/team/TeamPage'
import { TeamAccessGate, TeamProvider } from '@/features/team/context'
import { pressBack } from '@/components/ui/sheetStack'
import { mockTeamApi, teamApiDouble, teamUser } from '../../../../../../../tests/fixtures/teamEdition'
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
afterEach(() => { harness?.cleanup() })

it.each([390, 1440])('at %i px uses keyboard-emitted organization/Agent scopes, preserves focus and suppresses overflow', async (width) => {
  await page.viewport(width, width === 390 ? 844 : 960)
  await i18n.changeLanguage('en-US')
  rpc.mockReset()
  teamApiDouble.current = mockTeamApi('member')
  const long = 'A long department name '.repeat(8).trim()
  const agent = 'Team Agent scheduling and implementation '
    + 'space for Group X'
  const branch = { id: 'dept-parent', parent_id: null, name: 'Product Operations', has_children: true }
  const department = { id: 'dept-alpha', parent_id: branch.id, name: long, has_children: false }
  const sister = { id: 'dept-sister', parent_id: branch.id, name: 'Support Readiness', has_children: false }
  rpc.mockImplementation((name, args) => {
    const values = { version: 1, revision: 1, team_id: 'team-ming', next_cursor: null }
    switch (name) {
      case 'team_org_page': {
        const path = args.p_container_id === branch.id ? [branch] : [branch, department]
        const units = args.p_container_id === branch.id ? [department, sister] : !args.p_container_id ? [branch] : []
        const rows = args.p_view === 'path' ? path.map(({ id, name, parent_id }) => ({ id, name, parent_id })) : args.p_view === 'units' ? units : []
        return { data: { ...values, rows }, error: null }
      }
      case 'team_agents_page': return { data: { ...values, rows: [{ id: 'agent-x', name: agent, owner_id: 'person-1', owner_name: 'Jordan', unit_id: 'dept-alpha', avatar: null }] }, error: null }
      case 'team_agent_rooms_page': return { data: { ...values, agent_id: 'agent-x', rows: [{ id: 'room-one', name: 'Planning' },{ id: 'room-two', name: 'Delivery' }] }, error: null }
      case 'team_agent_room_activity': return { data: { ...values, agent_id: 'agent-x', room_id: args.p_room_id,
        source: 'shared_posts', rows: [{ id: 'visible-event', kind: 'posted_as_agent', occurred_at: '2026-12-08T12:00:00Z' }] }, error: null }
      default: throw new Error(name + ' was not expected during this view')
    }
  })
  harness = createReactHarness()
  harness.container.style.cssText = 'position:absolute;inset:0;display:flex;align-items:stretch'
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  const find = (label: string) => Array.from(harness.container.querySelectorAll('button')).find(el => el.textContent?.trim() === label)
  async function keyboardOpen(label: string) {
    await until('keyboard target is present', () => !!find(label))
    find(label)!.focus()
    await userEvent.keyboard('{Enter}')
  }
  await keyboardOpen('Organization')
  if (width === 390) {
    await until('mobile chooser launcher', () => !!find('Change department'))
    expect(find(long)).toBeUndefined()
    await keyboardOpen('Change department')
    await until('mobile chooser heading receives focus', () => document.activeElement?.textContent === 'Choose a department')
  }
  await keyboardOpen('Product Operations')
  await until('opened parent department', () => [...harness.container.querySelectorAll('h2')].some(el => el.textContent === 'Product Operations'))
  expect(rpc.mock.calls.filter(([, args]) => args.p_view === 'units' && args.p_container_id === branch.id)).toHaveLength(0)
  if (width === 390) {
    await keyboardOpen('Change department')
    await keyboardOpen('Show subdepartments')
    await until('mobile child level moves focus', () => document.activeElement?.textContent === 'Subdepartments')
    await until('mobile children become available', () => !!find(long))
    await act(async () => { pressBack() })
    await until('native Back restores branch row or chooser heading', () => ['Product Operations', 'Choose a department'].includes(document.activeElement?.textContent ?? ''))
    expect(find(long)).toBeUndefined()
    await keyboardOpen('Show subdepartments')
    await until('mobile step is active before changing scope', () => !!find(long))
    await keyboardOpen('Organization root')
    await until('leaving mobile child mode returns focus to the chooser', () => document.activeElement === find('Change department'))
    expect(find('Change department')?.getAttribute('aria-expanded')).toBe('false')
    expect(find(long)).toBeUndefined()
    await keyboardOpen('Change department')
    await keyboardOpen('Product Operations')
    await keyboardOpen('Change department')
  }
  await keyboardOpen('Show subdepartments')
  await keyboardOpen(long)
  await until('selected department title', () => [...harness.container.querySelectorAll('h2')].some(el => el.textContent === long))
  if (width === 390) {
    await until('selected narrow department receives focus', () => document.activeElement?.matches('h2') === true && document.activeElement.textContent === long)
    await keyboardOpen('Change department')
    await until('chooser restores selected department row or its heading', () => ['Choose a department', long].includes(document.activeElement?.textContent ?? ''))
    await act(async () => { pressBack() })
    expect(find('Change department')).toBe(document.activeElement)
    expect(find(long)).toBeUndefined()
  } else {
    await until('desktop leaf retains an actual sibling', () => !!find('Support Readiness'))
    expect(harness.container.querySelectorAll('[aria-current="location"]')).toHaveLength(1)
    await until('desktop focus returns to the actual verified department row', () =>
      document.activeElement === harness.container.querySelector('[data-org-unit="dept-alpha"][aria-current="location"]'))
  }
  await keyboardOpen('View Agents')
  const agentSearch = page.getByRole('searchbox', { name: 'Search by the start of an Agent name' })
  const searchRequests = () => rpc.mock.calls.filter(([name]) => name === 'team_agents_page').map(([, args]) => args.p_query)
  await until('initial Agent results', () => searchRequests().includes(''))
  const input = harness.container.querySelector<HTMLInputElement>('input[aria-label="Search by the start of an Agent name"]')!
  await agentSearch.click()
  await userEvent.keyboard('Te')
  await until('first keyboard search', () => searchRequests().includes('Te'))
  expect(input).toBe(document.activeElement)
  await userEvent.keyboard('am')
  await until('continues typing on the same element', () => searchRequests().includes('Team'))
  expect(input).toBe(document.activeElement)
  expect(input.value).toBe('Team')
  expect(searchRequests().filter(Boolean)).toEqual(['Te', 'Team'])
  const first = () => harness.container.querySelector<HTMLButtonElement>('.gg-team-workspace-list button')
  await until('Agent list ready', () => !!first())
  first()!.focus()
  await userEvent.keyboard('{Enter}')
  await until('detail keyboard focus', () => document.activeElement?.textContent === agent)
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity')).toHaveLength(0)
  await keyboardOpen('Delivery')
  await until('posted activity', () => !!harness.container.querySelector('time'))
  let opened: LinkNavigation['target'] | null = null
  const receive = (event: Event) => {
    const request = (event as CustomEvent<LinkNavigation>).detail
    event.preventDefault()
    opened = request.target
    request.resolve(undefined)
  }
  window.addEventListener(OPEN_LINK_TARGET, receive)
  try {
    await keyboardOpen('Open group')
    await until('ordinary group navigation was requested', () => opened !== null)
    expect(opened).toEqual({ kind: 'chat', chatId: 'room-two' })
    expect(rpc.mock.calls.filter(([name, args]) => name === 'team_agent_room_activity' && args.p_limit === 1)
      .map(([, args]) => args.p_room_id)).toEqual(['room-two'])
  } finally {
    window.removeEventListener(OPEN_LINK_TARGET, receive)
  }
  const viewport = harness.container.querySelector<HTMLElement>('[data-testid="team-workbench"]')!
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1)
  expect(viewport.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth + 1)
  const panes = viewport.querySelector('.gg-team-workspace-panes')!
  const left = panes.children[0]!.getBoundingClientRect(), detail = panes.children[1]!.getBoundingClientRect()
  if (width === 390) {
    expect(detail.top).toBeGreaterThan(left.top)
    const activity = harness.container.querySelector('time')!
    const scrollArea = activity.closest<HTMLElement>('[role="tabpanel"]')!
    scrollArea.scrollTop = scrollArea.scrollHeight
    activity.scrollIntoView({ block: 'center' })
    await until('selected room activity can enter the narrow viewport', () => {
      const item = activity.getBoundingClientRect(), area = scrollArea.getBoundingClientRect()
      const visible = Math.min(item.bottom, area.bottom, window.innerHeight) - Math.max(item.top, area.top, 0)
      return { visible, height: item.height, scrollTop: scrollArea.scrollTop, panelHeight: area.height, viewportHeight: window.innerHeight }
    }, ({ visible, height }) => height > 0 && visible + 0.25 >= height)
    await act(async () => { pressBack() })
    await until('returned focus to the selected department', () => document.activeElement?.matches('h2') === true && document.activeElement.textContent === long)
    await act(async () => { pressBack() })
  } else {
    expect(detail.left).toBeGreaterThan(left.left)
    await keyboardOpen('Back to organization scope')
    await until('desktop restored department focus', () => document.activeElement?.matches('h2') === true && document.activeElement.textContent === long)
    await keyboardOpen('Seats & credits')
  }
  await until('returned to credits', () => !!harness.container.querySelector('.gg-team-balance'))
})
