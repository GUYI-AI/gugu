import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { SessionModalHost } from '@/components/SessionModalHost'
import { modalStore } from '@renderer/lib/modal/modal-store'
import { applyLocalePreference, getLocaleSnapshot } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerContactsCatalog'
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
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))
const { ContactsPanel } = await import('@/components/ContactsPanel')
const { AnnouncementDrawer } = await import('@/components/chat/AnnouncementDrawer')
const language = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  modalStore.closeModal()
  harness?.cleanup()
  vi.restoreAllMocks()
  applyLocalePreference(language, false)
})

it.each([
  ['tag', 'zh-CN', '删除Studio', '删除标签「Studio」？', '删除'],
  ['notice', 'en-US', 'Delete', 'Delete this announcement?', 'Delete'],
] as const)('confirms deleting a %s in the app and restores focus on Escape', async (id, locale, trigger, question, label) => {
  await page.viewport(375, 812)
  applyLocalePreference(locale, false)
  deleteAnnouncement.mockClear()
  const native = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const deleteGroup = vi.fn(async () => {})
  const remove = id === 'tag' ? deleteGroup : deleteAnnouncement
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--bg);color:var(--fg)'
  await renderWithAppProviders(harness, <>
    {id === 'tag' ? <ContactsPanel mobile /> : <AnnouncementDrawer chatId="room" isAdmin head={title => <h2>{title}</h2>} />}
    <SessionModalHost />
  </>, {
    shellTab: 'contacts', auth: { id: 'me' }, chat: { identitiesById: { me: displayIdentity('me', { display_name: 'Ada' }) } },
    contacts: { deleteGroup, groups: [{ id: 'tag', name: 'Studio', owner_user_id: 'me', contactIds: [], sort_order: 0, created_at: '', updated_at: '' }] },
  })
  const button = page.getByRole('button', { name: trigger, exact: true })
  await expect.element(button).toBeVisible()
  const original = button.element()
  await button.click()
  expect(native).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  const dialog = page.getByRole('dialog', { name: question })
  await expect.element(dialog).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await until('the trigger regains focus', () => original === document.activeElement)
  expect(remove).not.toHaveBeenCalled()
  await button.click()
  await dialog.getByRole('button', { name: locale === 'zh-CN' ? '取消' : 'Cancel', exact: true }).click()
  await until('the trigger regains focus after cancellation', () => original === document.activeElement)
  expect(remove).not.toHaveBeenCalled()
  await button.click()
  await dialog.getByRole('button', { name: label }).click()
  expect(remove).toHaveBeenCalledExactlyOnceWith(id)
})
