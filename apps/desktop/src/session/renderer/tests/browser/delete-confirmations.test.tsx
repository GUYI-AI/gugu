import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { SessionModalHost } from '@/components/SessionModalHost'
import { modalStore } from '@renderer/lib/modal/modal-store'
import { applyLocalePreference, getLocaleSnapshot } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/styles/desktop-shell.css'
import '@renderer/index.css'

const deleteAnnouncement = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/chat', async () => {
  const chat = await import('../../../../../../../tests/support/contactsChatServiceTestDouble')
  return { ...chat, chatService: { ...chat.chatService, deleteAnnouncement, getAnnouncements: async () => [
    { id: 'notice', chatId: 'room', authorId: 'me', content: 'Studio', createdAt: '2026-11-14T00:00:00Z', likeCount: 0 },
  ] } }
})
vi.mock('@/lib/identityReadAdapter', async load => ({ ...await load<object>(), readDisplayIdentities: async () => [] }))
const { AnnouncementDrawer } = await import('@/components/chat/AnnouncementDrawer')
const language = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  modalStore.closeModal()
  harness?.cleanup()
  vi.restoreAllMocks()
  applyLocalePreference(language, false)
})

it('confirms deleting an announcement in the app and restores focus on Escape', async () => {
  await page.viewport(375, 812)
  applyLocalePreference('en-US', false)
  deleteAnnouncement.mockClear()
  const native = vi.spyOn(window, 'confirm').mockReturnValue(false)
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--bg);color:var(--fg)'
  await renderWithAppProviders(harness, <>
    <AnnouncementDrawer chatId="room" isAdmin head={title => <h2>{title}</h2>} />
    <SessionModalHost />
  </>, {
    shellTab: 'contacts', auth: { id: 'me' }, chat: { identitiesById: { me: displayIdentity('me', { display_name: 'Ada' }) } },
  })
  const button = page.getByRole('button', { name: 'Delete', exact: true })
  await expect.element(button).toBeVisible()
  const original = button.element()
  await button.click()
  expect(native).not.toHaveBeenCalled()
  expect(deleteAnnouncement).not.toHaveBeenCalled()
  const dialog = page.getByRole('dialog', { name: 'Delete this announcement?' })
  await expect.element(dialog).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await until('the trigger regains focus', () => original === document.activeElement)
  expect(deleteAnnouncement).not.toHaveBeenCalled()
  await button.click()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await until('the trigger regains focus after cancellation', () => original === document.activeElement)
  expect(deleteAnnouncement).not.toHaveBeenCalled()
  await button.click()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  expect(deleteAnnouncement).toHaveBeenCalledExactlyOnceWith('notice')
})
