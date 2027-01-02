// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveCategories } from '@/lib/contactCategories'
import { ct } from '@/components/contacts/contactsPanelStyles'
import { ContactsPanel } from '@/components/ContactsPanel'
import { PhonePartnersPage } from '@/mobile/partners/PhonePartnersPage'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { bindMembers } from '../../../support/rosterCells'
import { clickElement, contact, contactWithProfile, createReactHarness, renderWithAppProviders, typeInto } from '../../../support/testHarness'

vi.mock('@/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/lib/contactCategories', async () => {
  const { replica } = await import('@/lib/replica')
  return {
    contactCategories: replica({
      name: 'testContactCategories', scope: 'account',
      read: async () => [
        { id: 'projects', name: 'Projects', members: ['person:alice', 'chat:room', 'person:gone', 'person:bot', 'person:other', 'person:unresolved'] },
        { id: 'reading', name: 'Reading', members: ['person:alice'] },
      ],
    }),
    saveCategories: vi.fn(),
  }
})

const auth = { id: 'category-owner', email: 'person@example.test', nickname: 'Owner' }
const contacts = {
  contacts: [
    contact({ id: 'alice', display_name: 'Alice' }),
    contactWithProfile({ id: 'bot', display_name: 'Garden helper', type: 'agent', owner_user_id: auth.id }),
    contact({ id: 'unresolved', display_name: 'Unknown owner', type: 'agent' }),
    contact({ id: 'other', display_name: 'Other helper', type: 'agent', owner_user_id: 'alice' }),
  ],
  groupChats: [{ id: 'room', name: 'Garden', kind: 'group' as const, avatar_url: null, is_muted: false }],
}
let harness: ReturnType<typeof createReactHarness>
let unbind: () => void
beforeEach(() => {
  harness = createReactHarness()
  unbind = bindMembers(auth.id, { room: [auth.id, 'alice'] })
})
afterEach(() => { harness.cleanup(); unbind() })
const find = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!
const section = (key: string) => find('[data-section-key="' + key + '"]')

it('opens a mixed group, counts only current rows and keeps search in the original directory', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  await vi.waitFor(() => expect(section('projects')?.textContent).toContain('3'))
  await clickElement(section('projects'))
  expect(find('[data-contact-id="bot"]').textContent).toContain('Garden helper')
  expect(find('[data-contact-id="bot"]').draggable).toBe(false)
  expect(find('[data-contact-id="unresolved"]')).toBeNull()
  expect(find('[data-contact-id="other"]')).toBeNull()
  expect(find('[data-contact-id="alice"]').textContent).toContain('Alice')
  expect(find('[data-group-id="room"]').textContent).toContain('Garden')
  await clickElement(section('reading'))
  expect(find('[data-group-id="room"]')).toBeNull()
  await typeInto(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSearchInput + '"]') as HTMLInputElement, 'Alice')
  expect(harness.container.querySelectorAll('[data-search-hit="alice"]')).toHaveLength(1)
  await clickElement(find('[data-search-hit="alice"]'))
  expect(section('people').hasAttribute('data-selected')).toBe(true)
})

it('keeps an agent without a profile in the group without offering an unusable selection', async () => {
  const agent = contact({ id: 'bot', display_name: 'Garden helper', type: 'agent', owner_user_id: auth.id })
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts: { ...contacts, contacts: [agent] }, shellTab: 'contacts' })
  await vi.waitFor(() => expect(section('projects')).toBeTruthy())
  await clickElement(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSelectModeButton + '"]'))
  await clickElement(section('projects'))
  expect(find('[data-contact-id="bot"]').hasAttribute('aria-pressed')).toBe(false)
})

it('offers mixed grouping for an agent, person and room without a direct chat', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  await vi.waitFor(() => expect(section('projects')).toBeTruthy())
  await clickElement(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSelectModeButton + '"]'))
  await clickElement(section('projects'))
  for (const selector of ['[data-contact-id="bot"]', '[data-contact-id="alice"]', '[data-group-id="room"]']) {
    await clickElement(find(selector))
    expect(find(selector).getAttribute('aria-pressed')).toBe('true')
  }
  await clickElement(find('[data-testid="category-add-selected"]'))
  const options = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')]
  expect(options.find(row => row.textContent === 'Projects')?.getAttribute('aria-checked')).toBe('true')
  await clickElement(options.find(row => row.textContent === 'Reading')!)
  await clickElement([...document.querySelectorAll('button')].find(button => button.textContent === ct('panel.selectModeDone') && button.closest('[role="dialog"]'))!)
  expect(saveCategories).toHaveBeenCalledWith([{ kind: 'members', id: 'reading', add: ['person:alice', 'person:bot', 'chat:room'], remove: [] }])
})

it('lists only my agents in the member editor and removes just the unchecked reference', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  await vi.waitFor(() => expect(section('projects')).toBeTruthy())
  await clickElement(section('projects'))
  await clickElement([...harness.container.querySelectorAll('button')].find(button => button.textContent === ct('categories.members'))!)
  const options = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')]
  expect(options.some(row => row.textContent?.includes('Other helper'))).toBe(false)
  const agent = options.find(row => row.textContent?.includes('Garden helper'))!
  expect(agent.getAttribute('aria-checked')).toBe('true')
  await clickElement(agent)
  await clickElement([...document.querySelectorAll('button')].find(button => button.textContent === ct('panel.selectModeDone') && button.closest('[role="dialog"]'))!)
  expect(saveCategories).toHaveBeenLastCalledWith([{ kind: 'members', id: 'projects', add: [], remove: ['person:bot'] }])
})

it('selects a person and a group chat together without inviting a chat to another chat', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  await clickElement(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSelectModeButton + '"]'))
  await clickElement(section('people'))
  await clickElement(find('[data-contact-id="alice"]'))
  await clickElement(section('groups'))
  await clickElement(find('[data-group-id="room"]'))
  expect(find('[data-group-id="room"]').getAttribute('aria-pressed')).toBe('true')
  expect(find('[data-testid="category-add-selected"]')).toBeTruthy()
  const create = find('[data-testid="' + AUTOMATION_TEST_IDS.contactsCreateGroupFromSelection + '"]') as HTMLButtonElement
  expect(create.disabled).toBe(true)
})

it.each(['device', 'category'])('long-presses my agent on the phone %s page to edit its membership', async page => {
  await renderWithAppProviders(harness, <PhonePartnersPage user={auth} active onPushedChange={() => {}} onOpenGroupChat={vi.fn()} />, { auth, contacts })
  await vi.waitFor(() => expect(section('projects')?.textContent).toContain('3'))
  await clickElement(page === 'category' ? section('projects') : find('[data-section-key]:not([data-section-key="projects"]):not([data-section-key="reading"])'))
  const agent = find('[data-contact-id="bot"]')
  expect(agent?.querySelector('[data-agent-name]')?.textContent).toContain('Garden helper')
  await act(async () => {
    agent.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', pointerId: 1 }))
    await new Promise(resolve => setTimeout(resolve, 550))
  })
  const options = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')]
  expect(options.find(row => row.textContent === 'Projects')?.getAttribute('aria-checked')).toBe('true')
  await clickElement(options.find(row => row.textContent === 'Reading')!)
  await clickElement([...document.querySelectorAll('button')].find(button => button.textContent === ct('panel.selectModeDone') && button.closest('[role="dialog"]'))!)
  expect(saveCategories).toHaveBeenLastCalledWith([{ kind: 'members', id: 'reading', add: ['person:bot'], remove: [] }])
})

it('opens the same mixed collection on the phone and still enters the original chat', async () => {
  const enter = vi.fn()
  await renderWithAppProviders(harness, <PhonePartnersPage user={auth} active onPushedChange={() => {}} onOpenGroupChat={enter} />, { auth, contacts })
  await vi.waitFor(() => expect(section('projects')?.textContent).toContain('3'))
  await clickElement(section('projects'))
  const page = find('[data-testid="phone-category-page"]')
  expect(page.textContent).toContain('Garden helper')
  expect(page.textContent).not.toContain('Other helper')
  expect(page.textContent).toContain('Alice')
  await clickElement(page.querySelector<HTMLElement>('[data-testid="phone-partners-group"]')!)
  expect(enter).toHaveBeenCalledWith(contacts.groupChats[0])
})
