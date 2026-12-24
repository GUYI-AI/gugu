import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { applyLocalePreference, getLocaleSnapshot } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/components/chat/phone-details.css'

vi.mock('@/lib/chat', async () => {
  const chat = await import('../../../../../../../tests/support/contactsChatServiceTestDouble')
  return { ...chat, chatService: { ...chat.chatService, getAnnouncements: async () => [
    { id: 'notice', chatId: 'room', authorId: 'me', content: 'First line\nSecond line', createdAt: '2026-11-14T00:00:00Z', likeCount: 0 },
  ] } }
})
vi.mock('@/lib/identityReadAdapter', async load => ({ ...await load<object>(), readDisplayIdentities: async () => [] }))
const { AnnouncementDrawer } = await import('@/components/chat/AnnouncementDrawer')
const language = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); applyLocalePreference(language, false) })

it('on the phone an announcement keeps its line breaks and shows every action at a thumb’s size', async () => {
  await page.viewport(360, 780)
  applyLocalePreference('zh-CN', false)
  harness = createReactHarness()
  harness.container.setAttribute('data-phone-shell', '')
  await renderWithAppProviders(harness, <>
    <div className="gg-room-page-head" />
    <div><AnnouncementDrawer chatId="room" isAdmin head={title => <h2>{title}</h2>} /></div>
  </>, { auth: { id: 'me' } })
  await until('the announcement is read', () => harness.container.textContent!.includes('Second line'))
  const actions = [...harness.container.querySelectorAll<HTMLElement>('.gg-room-announcement-action')]
  expect(actions).toHaveLength(4)
  for (const action of actions) {
    const box = action.getBoundingClientRect()
    expect(getComputedStyle(action).visibility).toBe('visible')
    expect([box.width >= 36, box.height >= 40, box.right <= 360]).toEqual([true, true, true])
  }
  const body = [...harness.container.querySelectorAll('div')].find(one => one.textContent === 'First line\nSecond line' && !one.children.length)!
  expect(body.getBoundingClientRect().height).toBeGreaterThan(parseFloat(getComputedStyle(body).lineHeight) * 1.5)
})
