// The plain account switcher in my menu (@@@me-spaces, shuxue msg:7735419f): the other accounts signed in on this computer,
// personal first, the shown one not among them (msg:a8284c0e); an unread dot from each account's own process, a row a switch found signed out
// faded with 「需要重新登录」; 「创建或加入团队」 opens its second level; a pasted invitation link goes to the one inbox.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MeCreateOrJoin, MeSpaces } from '@/components/me/MeMenu'
import { MeSpaceDialogs } from '@/components/me/MeSpaceDialogs'
import { spaces } from '@/features/accounts/spaces'
import { TeamSpaceDialog } from '../../ui/TeamSpaceDialog'
import { teamInvitation } from '../../ui/invitation'
import { createReactHarness, renderWithAppProviders } from '../../../../../tests/support/testHarness'
import { until } from '../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'

const P = '5daf70b9-a0c9-462e-9af4-708b880cd2be', T1 = '3a284cba-d8f4-4170-8b72-7272acdd899e', T2 = '9d0c3b55-27a1-4d0e-8f43-8f9e0a1b2c3d'
const switched = vi.hoisted(() => ({ result: 'switched' as 'switched' | 'needs-sign-in', calls: [] as string[] }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {
  switchAccount: async (id: string) => { switched.calls.push(id); return switched.result },
  getSnapshot: () => ({ status: 'authenticated', session: null }) } }))
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, openPageSignIn: async () => null, describePageSignIn: async () => {},
    listPageSignIns: async () => [
      { accountId: T2, email: 'x@team.test', space: { kind: 'organization', name: '星河研究院' } },
      { accountId: P, email: 'me@example.test', space: { kind: 'personal', name: null } },
      { accountId: T1, email: 'y@team.test', space: { kind: 'organization', name: '咕咕科技' } },
    ] } }
})
const teamShown = vi.hoisted(() => ({ status: 'personal' as 'personal' | 'ready' }))
vi.mock('../../ui/context', async (original) => ({
  ...await original<typeof import('../../ui/context')>(), useTeamSession: () => ({ status: teamShown.status, retry() {} }),
}))
vi.mock('../../ui/invitation', async () => {
  const { createTeamInvitationInbox } = await import('../../ui/invitation-state')
  return { teamInvitation: createTeamInvitationInbox(() => () => {}) }
})

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await i18n.changeLanguage('zh-CN'); await page.viewport(600, 700)
  switched.result = 'switched'; switched.calls = []; teamShown.status = 'personal'
  // Each account's own process counts its unread badge; main hands the window the map (account-process:unread).
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { invoke: async () => ({ [T1]: 3, [T2]: 0 }), eventOn: () => () => {} }
})
afterEach(() => { harness?.cleanup(); teamInvitation.clear() })

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid=me-space]')]
const label = (row: HTMLElement) => row.querySelector('.gg-me-space-label')?.textContent ?? ''

it('lists the other accounts, not the shown one, dots the one with unread, and switches on a click', async () => {
  const chosen: string[] = []
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MeSpaces shownId={P} onSwitch={space => chosen.push(space.accountId)} onSignInAgain={() => {}} onCreateOrJoin={() => {}} />, { auth: null })
  await until('the two teams are listed', () => rows().length === 2)
  expect(rows().map(row => row.dataset.account)).toEqual([T1, T2])
  expect(rows().map(label)).toEqual(['咕咕科技团队', '星河研究院团队'])
  await until('the unread dot is on 咕咕科技 only', () => rows().map(row => !!row.querySelector('.gg-sidebar-badge')).join() === 'true,false')
  await userEvent.click(rows()[1]!)
  expect(chosen).toEqual([T2])
})

it('offers 「个人」 only while a team is shown, to go back', async () => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MeSpaces shownId={T1} onSwitch={() => {}} onSignInAgain={() => {}} onCreateOrJoin={() => {}} />, { auth: null })
  await until('listed', () => rows().length === 2)
  expect(rows().map(row => row.dataset.account)).toEqual([P, T2])
  expect(rows().map(label)).toEqual(['个人', '星河研究院团队'])
})

it('marks an account a switch found signed out, faded with 「需要重新登录」, and sends its click to signing in again', async () => {
  switched.result = 'needs-sign-in'
  const again: string[] = []
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MeSpaces shownId={P} onSwitch={space => { void spaces.switchTo(space.accountId) }} onSignInAgain={space => again.push(space.accountId)} onCreateOrJoin={() => {}} />, { auth: null })
  await until('listed', () => rows().length === 2)
  await userEvent.click(rows()[1]!)
  await until('星河研究院 needs signing in again', () => rows()[1]!.dataset.signedOut === 'true')
  expect(label(rows()[1]!)).toBe('星河研究院需要重新登录')
  expect(switched.calls).toEqual([T2])
  await userEvent.click(rows()[1]!)
  expect(again).toEqual([T2])
})

it('opens 「创建或加入团队」 as a second level with back, create and join', async () => {
  const went: string[] = []
  harness = createReactHarness()
  const options = { label: '创建或加入团队', rows: [{ kind: 'create' as const, title: '创建团队', subtitle: '' }, { kind: 'join' as const, title: '加入团队', subtitle: '' }] }
  await renderWithAppProviders(harness, <MeCreateOrJoin options={options} onBack={() => went.push('back')} onPick={kind => went.push(kind)} />, { auth: null })
  await userEvent.click(page.getByTestId('me-space-create'))
  await userEvent.click(page.getByTestId('me-space-join'))
  await userEvent.click(page.getByTestId('me-create-or-join-back'))
  expect(went).toEqual(['create', 'join', 'back'])
})

it('hands a pasted invitation link to the one invitation inbox, and says so when it is not one', async () => {
  let closed = 0
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamSpaceDialog request={{ kind: 'join' }} onPersonal={() => {}} onClose={() => { closed += 1 }} />, { auth: null })
  await userEvent.fill(page.getByTestId('me-space-join-link'), 'https://example.test/not-an-invitation')
  await userEvent.click(page.getByTestId('me-space-join-continue'))
  await until('the link is refused', () => document.body.textContent?.includes('邀请无效或已过期') === true)
  expect(closed).toBe(0)
  await userEvent.fill(page.getByTestId('me-space-join-link'), `gugu-dev://team/invite?region=cn#invitation_token=${'a'.repeat(64)}`)
  await userEvent.click(page.getByTestId('me-space-join-continue'))
  expect(closed).toBe(1)
  expect(teamInvitation.getSnapshot().pending).toBeTruthy()
})

it('fills the admin email of 创建团队 with my personal account email, to keep or change', async () => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MeSpaceDialogs dialog={{ kind: 'create' }} onClose={() => {}} />, { auth: { id: P, email: 'me@example.test' } })
  const email = () => document.querySelector<HTMLInputElement>('[role=dialog] input[type=email]')
  await until('the create dialog is open', () => !!email())
  expect(email()!.value).toBe('me@example.test')
  await userEvent.fill(email()!, 'admin@example.test')
  expect(email()!.value).toBe('admin@example.test')
})

it('leaves the admin email empty while a team is shown: its sign-in address is no one mailbox', async () => {
  teamShown.status = 'ready'
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MeSpaceDialogs dialog={{ kind: 'create' }} onClose={() => {}} />, { auth: { id: T1, email: `${T1}@team.gugu.invalid` } })
  const email = () => document.querySelector<HTMLInputElement>('[role=dialog] input[type=email]')
  await until('the create dialog is open', () => !!email())
  expect(email()!.value).toBe('')
})
