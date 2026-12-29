import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { edition } from '@gugu/edition/renderer'
import { ContactsPanel } from '@/components/ContactsPanel'
import { ChatRowContextMenu } from '@/components/chat/ChatRowContextMenu'
import { MemberProfilePopover, MemberProfileRoot } from '@/components/MemberProfilePopover'
import { MemberProfileAvatarButton } from '@/components/MemberProfileAvatarButton'
import { toIdentityProfile, type ActiveMemberProfile } from '@/components/memberProfileModels'
import { Popover } from '@/components/ui/Popover'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { contactsService } from '@/lib/contacts'
import { contactAliases, friendIds } from '@/lib/contactsReplicas'
import { chat, contact, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/styles/desktop-shell.css'
import '@renderer/index.css'

vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))

const peer = contact({ id: 'alice', display_name: 'Alice', avatar: null })
const identity = displayIdentity(peer.id, { display_name: peer.display_name })
const bob = displayIdentity('bob')
const room = chat({ kind: 'dm', peer_user_id: peer.id })
const other = chat({ id: 'another', kind: 'dm', peer_user_id: bob.id })
let h: ReturnType<typeof createReactHarness>
const save = vi.fn(async (_id: string, _text: string) => {})

beforeEach(async () => {
  await page.viewport(1100, 760)
  h = createReactHarness()
  h.container.style.cssText = 'position:fixed;inset:0;display:flex'
  save.mockClear()
  vi.spyOn(edition.directory, 'useMembers').mockReturnValue({ section: { title: 'Team', count: 1 }, people: [peer], notice: null })
})
afterEach(() => h.cleanup())

async function show(view: ReactNode, owner = 'me', alias = 'Private') {
  await renderWithAppProviders(h, view, {
    auth: { id: owner }, shellTab: 'contacts', contacts: { contacts: [], updateContactAlias: save },
    chat: { chats: [room, other], identitiesById: { alice: identity, bob }, profilesById: { alice: identity, bob } },
  })
  await act(async () => { contactAliases.at().set({ alice: alias, bob: 'Bob alias' }) })
  expect(friendIds.peekValue()).toEqual([])
}

it('shows my private alias in the directory and profile without offering friend actions', async () => {
  await show(<div data-contacts-modal="" style={{ flex: 1 }}><ContactsPanel /></div>)
  await page.elementLocator(h.container.querySelector('[data-section-key="organization"]')!).click()
  const row = page.elementLocator(h.container.querySelector('[data-contact-id="alice"]')!)
  expect(row.element().textContent).toContain('Private')
  await row.click({ button: 'right' })
  expect(page.getByTestId('contact-row-remove-contact').query()).toBeNull()
  await row.click()
  await expect.element(page.getByTestId('contacts-detail-alias-input')).toHaveValue('Private')
})

it('offers a private alias on a current colleague’s group member card', async () => {
  const handle = Popover.createHandle<ActiveMemberProfile>()
  const member = toIdentityProfile(identity, 'member', 'group')
  await show(<>
    <MemberProfileAvatarButton testId={AUTOMATION_TEST_IDS.messageAvatarProfileButton} member={member} profile={{ handle, payload: { member } }} />
    <MemberProfileRoot handle={handle}>{profile => <MemberProfilePopover profile={profile} onClose={() => handle.close()} />}</MemberProfileRoot>
  </>)
  await page.getByTestId(AUTOMATION_TEST_IDS.messageAvatarProfileButton).click()
  await expect.element(page.getByTestId(AUTOMATION_TEST_IDS.groupMemberProfileMenu)).toBeVisible()
  const input = document.querySelector<HTMLInputElement>('[data-profile-alias-input]')
  expect(input?.value).toBe('Private')
  await act(async () => {
    await userEvent.fill(input!, ' Changed ')
    await userEvent.keyboard('{Enter}')
  })
  expect(save).toHaveBeenCalledExactlyOnceWith('alice', 'Changed')
  expect(friendIds.peekValue()).toEqual([])
})

const menu = (dm = room) => <ChatRowContextMenu chat={dm} x={40} y={100} onPin={vi.fn()} onHide={vi.fn()} onSetNotificationLevel={vi.fn()} onClose={vi.fn()} />

it('shows the same alias in a colleague DM and drops the editor when the colleague leaves', async () => {
  await show(menu())
  await page.getByTestId('conversation-row-set-alias').click()
  await expect.element(page.getByTestId('contact-alias-sheet-input')).toHaveValue('Private')
  vi.mocked(edition.directory.useMembers).mockReturnValue({ section: { title: 'Team', count: 0 }, people: [], notice: null })
  await show(menu())
  expect(page.getByTestId('contact-alias-sheet-input').query()).toBeNull()
  expect(page.getByTestId('conversation-row-set-alias').query()).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it.each(['stranger', 'self', 'pending', 'no directory', 'removed person'])('keeps a saved alias from granting access to %s', async kind => {
  vi.mocked(edition.directory.useMembers).mockReturnValue({
    section: kind === 'no directory' ? null : { title: 'Team', count: kind === 'pending' ? undefined : 1 },
    people: kind === 'stranger' ? [bob] : [{ ...peer, removed_at: kind === 'removed person' ? '2026-10-01' : null }], notice: null,
  })
  await show(menu(), kind === 'self' ? 'alice' : 'me')
  await expect.element(page.getByTestId('conversation-row-pin')).toBeVisible()
  expect(page.getByTestId('conversation-row-set-alias').query()).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it.each(['account', 'person'])('keeps a draft on rerender but closes it on a change of %s and back', async kind => {
  vi.mocked(edition.directory.useMembers).mockReturnValue({ section: { title: 'Team', count: 2 }, people: [peer, bob], notice: null })
  const trigger = page.getByTestId('conversation-row-set-alias')
  const field = page.getByTestId('contact-alias-sheet-input')
  const draft = () => (field.element() as HTMLInputElement).value
  const switchAway = () => kind === 'account' ? show(menu(), 'two', 'Second') : show(menu(other), 'one')
  await show(menu(), 'one')
  await trigger.click()
  await act(async () => { await field.fill('Unsent') })
  await show(menu(), 'one')
  expect(draft()).toBe('Unsent')
  await switchAway()
  expect(field.query()).toBeNull()
  await show(menu(), 'one')
  expect(field.query()).toBeNull()
  await trigger.click()
  expect(draft()).toBe('Private')
  await switchAway()
  expect(field.query()).toBeNull()
  await trigger.click()
  expect(draft()).toBe(kind === 'account' ? 'Second' : 'Bob alias')
  expect(save).not.toHaveBeenCalled()
})

it('does not offer a blank editor during the alias read or on failure', async () => {
  const pending = Promise.withResolvers<Record<string, string | null>>()
  vi.spyOn(contactsService, 'getFriendIds').mockResolvedValue([])
  vi.spyOn(contactsService, 'getContactAliases').mockReturnValue(pending.promise)
  await renderWithAppProviders(h, menu(), {
    auth: { id: 'me' }, contacts: { updateContactAlias: save },
    chat: { chats: [room, other], identitiesById: { alice: identity, bob }, profilesById: { alice: identity, bob } },
  })
  await expect.element(page.getByTestId('conversation-row-pin')).toBeVisible()
  expect(contactAliases.peek().state).toBe('unknown')
  expect(page.getByTestId('conversation-row-set-alias').query()).toBeNull()
  await act(async () => { pending.reject(new Error('offline')) })
  await vi.waitFor(() => expect(contactAliases.peek().state).toBe('error'))
  expect(page.getByTestId('conversation-row-set-alias').query()).toBeNull()
  expect(save).not.toHaveBeenCalled()
})
