// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { pressBack } from '@/components/ui/sheetStack'
import { TeamAccessGate, TeamProvider } from '@/features/team/context'
import { TeamPage } from '@/features/team/TeamPage'
import { readTeamGroupActivity } from '@/features/team/teamGroupActivityRead'
import { TeamActivityMembershipLost, type TeamActivitySource } from '@/features/team/teamAgentDirectory'
import { mockTeamApi, teamApiDouble, teamContext, teamProfile, teamUser } from '../fixtures/teamEdition'
import { chat, createReactHarness, displayIdentity, renderWithAppProviders } from '../support/testHarness'
import { until } from '../support/awaitCondition'

vi.mock('@/features/team/runtime', async () => (await import('../fixtures/teamEdition')).teamRuntimeDouble)
vi.mock('@/features/team/teamGroupActivityRead', () => ({ readTeamGroupActivity: vi.fn() }))
const read = vi.mocked(readTeamGroupActivity)
let mount: ReturnType<typeof createReactHarness>
const root = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll('button')).find(el =>
  el.getAttribute('aria-label') === label || el.textContent?.trim() === label)
async function press(element: HTMLElement | null | undefined) { expect(element).toBeTruthy(); await act(async () => { element!.click() }) }
async function selectGroup(id: string) {
  const picker = root().querySelector('select')!
  await act(async () => { picker.value = id; picker.dispatchEvent(new Event('change', { bubbles: true })) })
}
const source = (groupId: string): TeamActivitySource => ({
  groupId, memberIds: [teamUser.id, 'agent-01'],
  signals: [{ chat_id: groupId, agent_user_id: 'agent-01', last_active_at: '2026-12-01T18:02:00Z' }],
  tasks: [{ chat_id: groupId, id: 'task-01', owner_agent_user_id: 'agent-01', status: 'review', updated_at: '2026-12-01T18:03:00Z' }],
})

beforeEach(async () => { await i18n.changeLanguage('en-US'); read.mockReset(); mount = createReactHarness() })
afterEach(() => { mount.cleanup() })

async function renderGroups(groups: string[]) {
  await renderWithAppProviders(mount, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, {
    auth: teamUser,
    chat: { chats: groups.map(name => chat({ id: name, name, kind: 'group', my_role: 'member', member_user_ids: [teamUser.id, 'agent-01'] })),
      identitiesById: { 'agent-01': displayIdentity('agent-01', { type: 'agent', display_name: 'Kite', owner_user_id: teamUser.id }) } },
  })
}
async function open(twoPages = false, groups = ['Alpha', 'Beta']) {
  const api = mockTeamApi('member')
  teamApiDouble.current = !twoPages ? api : { ...api, directorySummary: async args => {
    const page = await api.directorySummary({})
    return { ...page, members: args?.cursor ? page.members.slice(1) : page.members.slice(0, 1), next_cursor: args?.cursor ? null : 'p2' }
  } }
  await renderGroups(groups)
  await until('ordinary member sees team map entry', () => !!button(mount.container, 'Team map'))
  await press(button(mount.container, 'Team map'))
  await until('current roster rendered in dialog', () => !!root()?.querySelector('.gg-team-map-branches li button'))
}
it('opens from member settings, follows an owner to an agent, and reads only an explicitly selected group if several match', async () => {
  read.mockImplementation(async (_account, groupId) => source(groupId))
  await open()
  expect(root().textContent).not.toContain('lin@example.test')
  expect(root().textContent).not.toContain('Kite')
  await press(root().querySelector<HTMLButtonElement>('.gg-team-map-branches li button'))
  await press(button(root(), 'View group activity for Kite'))
  expect(read).not.toHaveBeenCalled()
  expect(root().querySelector('select')?.value).toBe('')
  await selectGroup('Beta')
  await until('task state and activity row', () => root().querySelectorAll('time').length === 2)
  expect(read.mock.calls.map(([viewer, group, , agent]) => [viewer, group, agent])).toEqual([[teamUser.id, 'Beta', 'agent-01']])
  expect(root().querySelector('.gg-team-map-events li')?.textContent).toContain('In review')
})
it('does not paint a late group result after navigating to another member page', async () => {
  let resolve!: (result: TeamActivitySource) => void
  read.mockImplementation(() => new Promise(done => { resolve = done }))
  await open(true)
  await press(button(root(), 'Agent activity'))
  await selectGroup('Alpha')
  await until('selected group read in flight', () => read.mock.calls.length > 0)
  await press(button(root(), 'Next page'))
  await until('new member page', () => root().textContent?.includes('周宁') === true)
  await act(async () => { resolve(source('Alpha')) })
  expect(root().textContent).not.toContain('Kite')
  expect(root().querySelector('time')).toBeNull()
  await press(button(root(), 'Agent activity'))
  expect(root().textContent).toContain('No visible groups linked')
  expect(read).toHaveBeenCalledTimes(1)
})

it('bounds group picker options even for members in hundreds of groups without issuing activity requests on paging', async () => {
  await open(false, Array.from({ length: 101 }, (_, i) => 'Group ' + String(i).padStart(3, '0')))
  await press(button(root(), 'Agent activity'))
  expect(root().querySelector('select')?.options).toHaveLength(51)
  await press(button(root(), 'Next groups'))
  expect(root().querySelector('select')?.options[1]?.value).toBe('Group 050')
  await press(button(root(), 'Next groups'))
  expect(root().querySelector('select')?.options).toHaveLength(2)
  expect(read).not.toHaveBeenCalled()
})

it('closes the open map on account change and never paints a late result from team A in team B', async () => {
  let resolve!: (result: TeamActivitySource) => void
  read.mockImplementation(() => new Promise(done => { resolve = done }))
  await open()
  await press(button(root(), 'Agent activity'))
  await selectGroup('Beta')
  await until('team A activity read pending', () => read.mock.calls.length > 0)
  const userB = { ...teamUser, id: 'person-B', nickname: 'Team B member' }
  const context = { ...teamContext(), team_id: 'team-B', team_name: 'Team B', member_id: 'seat-B', member_identity_id: userB.id }
  const profile = teamProfile(), base = mockTeamApi('member')
  teamApiDouble.current = { ...base, context: async () => context, profile: async () => ({ ...profile,
    team: { id: context.team_id, name: context.team_name }, profile: { ...profile.profile, name: userB.nickname },
    membership: { ...profile.membership, id: context.member_id, identity_id: userB.id } }),
    directorySummary: async () => {
      const first = await base.directorySummary({})
      const row = { ...first.members[0]!, id: context.member_id, name: userB.nickname, identity_id: userB.id }
      return { ...first, team_id: context.team_id, team_name: context.team_name, total_count: 1, matching_count: 1, members: [row], next_cursor: null }
    } }
  await renderWithAppProviders(mount, <TeamProvider user={userB}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, { auth: userB })
  await until('team B roster present', () => mount.container.textContent?.includes(userB.nickname) === true)
  expect(root()).toBeNull()
  await act(async () => { resolve(source('Beta')) })
  await press(button(mount.container, 'Team map'))
  await until('team B map present', () => !!root()?.querySelector('.gg-team-map-root'))
  expect(root().textContent).toContain(userB.nickname)
  expect(root().textContent).not.toContain('林晓')
  await press(button(root(), 'Agent activity'))
  expect(root().textContent).toContain('No visible groups linked')
  expect(root().querySelector('time')).toBeNull()
})

it('forgets a removed group; rejoining alone cannot select it or read again', async () => {
  read.mockImplementation(async (_viewer, group) => source(group))
  await open()
  await press(button(root(), 'Agent activity'))
  await selectGroup('Beta')
  await until('Beta activity appeared', () => !!root().querySelector('time'))
  await renderGroups(['Alpha'])
  await until('visibility change explained', () => root().textContent!.includes('Access changed'))
  expect(root().querySelector('time')).toBeNull()
  await renderGroups(['Alpha', 'Beta'])
  expect(root().querySelector('select')?.value).toBe('')
  expect(read).toHaveBeenCalledTimes(1)
  await selectGroup('Beta')
  await until('explicit choice reads Beta again', () => read.mock.calls.length === 2)
})
it('sends native back to the top dialog and returns keyboard focus to the map opener', async () => {
  await open()
  const opener = button(mount.container, 'Team map')!
  root().querySelector('button')!.focus()
  await act(async () => { pressBack() })
  await until('dialog dismissed', () => !root())
  await until('opener regains focus', () => document.activeElement === opener)
})

it('masks rows on failed refresh, allows retry, but forgets the selection on definitive fresh-roster denial', async () => {
  const denied = new TeamActivityMembershipLost()
  let error: Error | null = null
  read.mockImplementation(async (_viewer, group) => { if (error) throw error; return source(group) })
  await open()
  await press(button(root(), 'Agent activity'))
  await selectGroup('Beta')
  await until('activity ready to refresh', () => !!button(root(), 'Refresh activity'))
  error = new Error('Transient connection failure')
  await press(button(root(), 'Refresh activity'))
  await until('read failure shown', () => !!root().querySelector('[role="alert"]'))
  expect(root().querySelector('time')).toBeNull()
  expect(root().querySelector('select')?.value).toBe('Beta')
  error = null
  await press(button(root(), 'Retry'))
  await until('successful retry', () => !!root().querySelector('time'))
  error = denied
  await press(button(root(), 'Refresh activity'))
  await until('fresh membership failure clears even a cached local group', () => root().textContent!.includes('Access changed'))
  expect(root().querySelector('select')?.value).toBe('')
  expect(root().querySelector('time')).toBeNull()
  error = null
  await renderGroups(['Alpha', 'Beta'])
  expect(read).toHaveBeenCalledTimes(4)
  await selectGroup('Beta')
  await until('subsequent explicit choice reads', () => !!root().querySelector('time'))
  expect(read).toHaveBeenCalledTimes(5)
})
