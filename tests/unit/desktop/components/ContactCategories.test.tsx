// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ContactsPanel } from '@/components/ContactsPanel'
import { PhonePartnersPage } from '@/mobile/partners/PhonePartnersPage'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { bindMembers } from '../../../support/rosterCells'
import { clickElement, contact, createReactHarness, renderWithAppProviders, typeInto } from '../../../support/testHarness'

vi.mock('@/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/lib/contactCategories', async () => {
  const { replica } = await import('@/lib/replica')
  return {
    contactCategories: replica({
      name: 'testContactCategories', scope: 'account',
      read: async () => [
        { id: 'projects', name: 'Projects', members: ['person:alice', 'chat:room', 'person:gone'] },
        { id: 'reading', name: 'Reading', members: ['person:alice'] },
      ],
    }),
    saveCategories: vi.fn(),
  }
})

const auth = { id: 'category-owner', email: 'person@example.test', nickname: 'Owner' }
const contacts = {
  contacts: [contact({ id: 'alice', display_name: 'Alice' })],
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

const tab = (key: string) => find('[data-testid="directory-' + key + '"]')

it('filters the desktop directory without displaying saved categories', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  expect(section('projects')).toBeNull()
  await clickElement(tab('groups'))
  expect(find('[data-group-id="room"]').textContent).toContain('Garden')
  expect(section('people')).toBeNull()
  await clickElement(tab('people'))
  expect(find('[data-contact-id="alice"]').textContent).toContain('Alice')
  expect(section('groups')).toBeNull()
  await clickElement(tab('all'))
  await typeInto(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSearchInput + '"]') as HTMLInputElement, 'Alice')
  expect(harness.container.querySelectorAll('[data-search-hit="alice"]')).toHaveLength(1)
  await clickElement(find('[data-search-hit="alice"]'))
  expect(section('people').hasAttribute('data-selected')).toBe(true)
})

it('selects a person and a group chat together without inviting a chat to another chat', async () => {
  await renderWithAppProviders(harness, <ContactsPanel />, { auth, contacts, shellTab: 'contacts' })
  await clickElement(find('[data-testid="' + AUTOMATION_TEST_IDS.contactsSelectModeButton + '"]'))
  await clickElement(section('people'))
  await clickElement(find('[data-contact-id="alice"]'))
  await clickElement(section('groups'))
  await clickElement(find('[data-group-id="room"]'))
  expect(find('[data-group-id="room"]').getAttribute('aria-pressed')).toBe('true')
  expect(find('[data-testid="category-add-selected"]')).toBeNull()
  const create = find('[data-testid="' + AUTOMATION_TEST_IDS.contactsCreateGroupFromSelection + '"]') as HTMLButtonElement
  expect(create.disabled).toBe(true)
})

it('folds friends and groups independently on the phone and opens the original chat', async () => {
  const enter = vi.fn()
  await renderWithAppProviders(harness, <PhonePartnersPage user={auth} active onPushedChange={() => {}} onOpenGroupChat={enter} />, { auth, contacts })
  expect(section('projects')).toBeNull()
  expect(tab('all')).toBeNull()
  const friends = find('[data-testid="phone-directory-friends"]')
  const groups = find('[data-testid="phone-directory-groups"]')
  expect(friends.getAttribute('aria-expanded')).toBe('true')
  await clickElement(friends)
  expect(friends.getAttribute('aria-expanded')).toBe('false')
  expect(find('[data-testid="phone-partners-group"]').textContent).toContain('Garden')
  await clickElement(groups)
  await clickElement(friends)
  expect(find('[data-testid="phone-partners-friend"]').textContent).toContain('Alice')
  expect(groups.getAttribute('aria-expanded')).toBe('false')
  await clickElement(groups)
  await clickElement(find('[data-testid="phone-partners-group"]'))
  expect(enter).toHaveBeenCalledWith(contacts.groupChats[0])
})
