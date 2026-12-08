import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TeamAccessGate, TeamProvider } from '@/features/team/context'
import { TeamPage } from '@/features/team/TeamPage'
import { i18n } from '@/i18n'
import { readTeamGroupActivity } from '@/features/team/teamGroupActivityRead'
import { mockTeamApi, teamApiDouble, teamUser } from '../../../../../../../tests/fixtures/teamEdition'
import { chat, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/lib/stores/app-state'

vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
vi.mock('@/features/team/teamGroupActivityRead', () => ({ readTeamGroupActivity: vi.fn() }))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup() })

it('works by keyboard at 390 px: follows an owner, distinguishes two same-name groups, and escapes back to its opener', async () => {
  await page.viewport(390, 844)
  await i18n.changeLanguage('en-US')
  const duplicate = 'A very long shared group name '.repeat(6).trim()
  const name = 'An exceptionally long Agent name '.repeat(4).trim()
  teamApiDouble.current = mockTeamApi('member')
  vi.mocked(readTeamGroupActivity).mockImplementation(async (_account, groupId) => ({ groupId,
    memberIds: [teamUser.id, 'cloud-01'], tasks: [],
    signals: [{ chat_id: groupId, agent_user_id: 'cloud-01', last_active_at: '2026-12-01T18:02:00Z' }] }))
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>, {
    auth: teamUser, chat: {
      chats: ['group-east01', 'group-west02'].map(id => chat({ id, name: duplicate, kind: 'group', my_role: 'member', member_user_ids: [teamUser.id, 'cloud-01'] })),
      identitiesById: { 'cloud-01': displayIdentity('cloud-01', { type: 'agent', display_name: name, owner_user_id: teamUser.id }) },
    },
  })
  const button = (label: string) => Array.from(harness.container.querySelectorAll('button')).find(el => el.textContent === label)
  await until('team map action', () => !!button('Team map'))
  const opener = button('Team map')!
  opener.focus()
  await userEvent.keyboard('{Enter}')
  const popup = () => document.querySelector<HTMLElement>('[role="dialog"]')
  await until('first owner', () => !!popup()?.querySelector('.gg-team-map-branches li button'))
  popup()!.querySelector<HTMLButtonElement>('.gg-team-map-branches li button')!.focus()
  await userEvent.keyboard('{Enter}{Tab}{Enter}')
  await until('group picker is focused after drilling down', () => document.activeElement?.tagName === 'SELECT')
  const picker = document.activeElement as HTMLSelectElement
  expect([...picker.options].map(o => o.text)).toEqual(['Choose a group', duplicate + ' · east01', duplicate + ' · west02'])
  expect(readTeamGroupActivity).not.toHaveBeenCalled()
  // The select's option values are IDs: two identical names remain two destinations.
  await page.getByRole('combobox', { name: 'Group' }).selectOptions('group-west02')
  await until('selected Agent activity visible', () => !!popup()?.querySelector('time'))
  expect(vi.mocked(readTeamGroupActivity).mock.calls.map(([, group, , agent]) => [group, agent])).toEqual([['group-west02', 'cloud-01']])
  const dialog = popup()!
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1)
  expect(dialog.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth)
  await userEvent.keyboard('{Escape}')
  await until('closed and focus restored', () => !popup() && document.activeElement === opener)
})
