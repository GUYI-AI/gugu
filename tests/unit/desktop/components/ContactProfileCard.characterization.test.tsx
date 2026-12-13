// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentContactProfileCard } from '@/components/contacts/ContactProfileCard'
import type { AgentRequestState } from '@/components/contacts/agentContactRequest'
import { i18n } from '@/i18n'
import '@/i18n/registerContactsCatalog'
import { clickElement, contact, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))

const agent = contact({ id: 'other-agent', type: 'agent', owner_user_id: 'other-owner', display_name: 'Research agent' })
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

const action = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="contact-shared-agent-primary-action"]')

it('omits the shared group action without a request state', async () => {
  await renderWithAppProviders(harness, <AgentContactProfileCard contact={agent} />, { contacts: {} })
  expect(action()).toBeNull()
})

const cases: { state: AgentRequestState; hasRequest: boolean; hasGroup: boolean; label: string; called: 'request' | 'open' | null }[] = [
  { state: 'available', hasRequest: true, hasGroup: true, label: 'requestJoin', called: 'request' },
  { state: 'available', hasRequest: false, hasGroup: true, label: 'requestJoin', called: null },
  { state: 'requesting', hasRequest: true, hasGroup: true, label: 'requesting', called: null },
  { state: 'requested', hasRequest: true, hasGroup: true, label: 'requested', called: null },
  { state: 'joined', hasRequest: true, hasGroup: true, label: 'open', called: 'open' },
  { state: 'joined', hasRequest: true, hasGroup: false, label: 'joined', called: null },
]

it.each(cases)('renders $label for shared agent state $state', async ({ state, hasRequest, hasGroup, label, called }) => {
  const request = vi.fn()
  const open = vi.fn()
  await renderWithAppProviders(harness, (
    <AgentContactProfileCard
      contact={agent}
      requestState={state}
      onRequest={hasRequest ? request : undefined}
      onOpenGroup={hasGroup ? open : undefined}
    />
  ), { contacts: {} })
  const button = action()!
  expect(button.textContent).toBe(i18n.t(`contacts:commonGroups.${label}`))
  expect(button.disabled).toBe(called === null)
  await clickElement(button)
  expect(request).toHaveBeenCalledTimes(called === 'request' ? 1 : 0)
  expect(open).toHaveBeenCalledTimes(called === 'open' ? 1 : 0)
})
