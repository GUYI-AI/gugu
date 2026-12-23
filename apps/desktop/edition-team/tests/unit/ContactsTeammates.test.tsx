// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ContactsPanel } from '../../../src/components/ContactsPanel'
import { PhonePartnersPage } from '../../../src/mobile/partners/PhonePartnersPage'
import { DevicesContext } from '../../../src/store/devicesContext'
import { clickElement, createNode, createReactHarness, renderWithAppProviders } from '../../../../../tests/support/testHarness'

// A team account finds its teammates on the contacts page and messages them from the card; no friendship involved.
const state = vi.hoisted(() => ({ team: true }))
const directory = vi.hoisted(() => vi.fn())
vi.mock('../../ui/context', async (original) => ({
  ...await original<typeof import('../../ui/context')>(), useTeamAccount: () => state.team,
}))
vi.mock('../../ui/runtime', () => ({ teamApi: { directory } }))
vi.mock('../../../src/lib/chat', () => import('../../../../../tests/support/contactsChatServiceTestDouble'))
vi.mock('../../../src/hooks/useAgentDisplayStatus', () => import('../../../../../tests/support/agentDisplayStatusTestDouble'))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  state.team = true
  directory.mockReset().mockResolvedValue({ members: [{ identity_id: 'owner-1', name: 'Owner', avatar: null, role: 'member' },
    { identity_id: 'mate', name: 'Teammate', avatar: null, role: 'member' }], next_cursor: null })
})
afterEach(() => harness.cleanup())

async function render(page: typeof ContactsPanel | typeof PhonePartnersPage, onSwitchToChat = vi.fn()) {
  const node = createElement(DevicesContext.Provider, { value: { devices: [], loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] } },
    createNode(page, { mobile: false, active: true, user: { id: 'owner-1' }, onPushedChange: () => {}, onSwitchToChat } as never))
  await renderWithAppProviders(harness, node, { shellTab: 'contacts',
    auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' }, contacts: { contacts: [], groupChats: [] }, chat: { chats: [] } })
  return onSwitchToChat
}
const teamNav = () => document.querySelector<HTMLElement>('[data-testid="contacts-section-nav"][data-section-key="organization"]')
const send = () => [...document.querySelectorAll('button')].find((button) => button.textContent === '发消息')!

it('lists teammates in a team section and opens a conversation from the card', async () => {
  const onSwitchToChat = await render(ContactsPanel)
  await vi.waitFor(() => expect(teamNav()?.textContent).toBe('团队1'))
  await clickElement(teamNav()!)
  await clickElement(document.querySelector<HTMLElement>('[data-contact-id="mate"]')!)
  await clickElement(send())
  expect(onSwitchToChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'mate' }))
})

it('does the same on the phone', async () => {
  const onSwitchToChat = await render(PhonePartnersPage)
  const row = () => document.querySelector<HTMLElement>('[data-testid="phone-partners-member"]')
  await vi.waitFor(() => expect(row()?.textContent).toContain('Teammate'))
  await clickElement(row()!)
  await clickElement(send())
  expect(onSwitchToChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'mate' }))
})

it('has no team section for a personal account', async () => {
  state.team = false
  await render(ContactsPanel)
  expect(document.querySelector('[data-testid="contacts-section-nav"]')).not.toBeNull()
  expect(teamNav()).toBeNull()
  expect(directory).not.toHaveBeenCalled()
})
