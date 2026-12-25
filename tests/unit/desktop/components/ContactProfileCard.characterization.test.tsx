// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentContactProfileCard } from '@/components/contacts/ContactProfileCard'
import { i18n } from '@/i18n'
import '@/i18n/registerContactsCatalog'
import { clickElement, contact, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))

const agent = contact({ id: 'other-agent', type: 'agent', owner_user_id: 'other-owner', display_name: 'Research agent' })
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

const action = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="contact-shared-agent-primary-action"]')

it('offers no action on somebody else\'s agent we share no group with', async () => {
  await renderWithAppProviders(harness, <AgentContactProfileCard contact={agent} />, { contacts: {} })
  expect(action()).toBeNull()
})

it('opens the group we share with somebody else\'s agent', async () => {
  const open = vi.fn()
  await renderWithAppProviders(harness, <AgentContactProfileCard contact={agent} onOpenGroup={open} />, { contacts: {} })
  const button = action()!
  expect(button.textContent).toBe(i18n.t('contacts:commonGroups.open'))
  await clickElement(button)
  expect(open).toHaveBeenCalledTimes(1)
})
