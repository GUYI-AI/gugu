import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { TeamProvider, TeamAccessGate, useTeamAccount } from '@/features/team/context'
import { TeamPanel } from '@/features/team/TeamPanel'
import { useTeamMenuCredits } from '@/features/team/menuCredits'
import { settingsSectionsForAccount } from '@/components/settings/sectionsForAccount'
import { mockTeamApi, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/lib/stores/app-state'

// A community backend runs no team organization (`team_org`): the team context lives in `team-billing`, which it does not
// ship. A team-marked account must still enter the product, with no team entry and no team read.
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); queryClient.clear() })

function Product() {
  const team = useTeamAccount(), menu = useTeamMenuCredits(true)
  return <div data-testid="product">
    <span data-testid="team-account">{String(team)}</span>
    <span data-testid="menu-team-credits">{String(menu !== null)}</span>
    <span data-testid="settings-sections">{settingsSectionsForAccount(['account', 'team', 'subscriptions'], team, true).join(',')}</span>
    <TeamPanel initialSection="members" onClose={() => {}} />
  </div>
}

async function mount() {
  const api = mockTeamApi('superadmin'), context = vi.fn(api.context)
  teamApiDouble.current = { ...api, context }
  harness = createReactHarness()
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><Product /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  return { context }
}
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent

it('a team account enters a community installation with no team entry and no team read', async () => {
  resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set() })
  const { context } = await mount()
  await until('the product is shown', () => text('team-account') !== undefined)
  expect(document.querySelector('.gg-team-access-blocker')).toBeNull()
  expect(document.querySelector('.gg-team-preserved-product')?.hasAttribute('inert')).toBe(false)
  expect(text('team-account')).toBe('false')
  expect(text('menu-team-credits')).toBe('false')
  expect(text('settings-sections')).toBe('account,subscriptions')
  expect(document.querySelector('.gg-team-nav')).toBeNull()
  expect(context).not.toHaveBeenCalled()
})

it('waits for the installation to answer, then follows the answer', async () => {
  resetInstallationCapabilitiesForTest(null)
  const { context } = await mount()
  await until('the gate waits', () => document.querySelector('.gg-team-access-blocker [role=status], .gg-team-access-blocker[role=status]') !== null)
  expect(document.querySelector('[data-testid="product"]')).toBeNull()
  expect(context).not.toHaveBeenCalled()
  await act(async () => { resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set() }) })
  await until('the product is shown', () => text('team-account') === 'false')
  expect(document.querySelector('.gg-team-access-blocker')).toBeNull()
  expect(context).not.toHaveBeenCalled()
})

it('reads the team context where the installation offers team organization', async () => {
  const { context } = await mount()
  await until('the team panel is shown', () => document.querySelector('.gg-team-nav') !== null)
  expect(text('team-account')).toBe('true')
  expect(text('settings-sections')).toBe('account,team')
  expect(context).toHaveBeenCalled()
})
