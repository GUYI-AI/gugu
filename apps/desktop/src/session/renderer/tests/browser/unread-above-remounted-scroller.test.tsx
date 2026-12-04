import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import type { CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { chat, createReactHarness, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

// An opening lands at the latest message with 「↑ New messages」 for the first unread above. The tail reconcile that follows
// replaces the window's view (a new scroller element) while the first unread keeps its place in the rows. Scrolling the new
// scroller up to that message must still end the pill: it used to keep listening to the scroller it first saw.
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

const group = chat({ id: 'group', kind: 'group', name: 'Group', ...unread(0), next_message_seq: 41 })
const messages = Array.from({ length: 40 }, (_, i) => message({ id: `m${i + 1}`, seq: i + 1, chat_id: 'group', sender_user_id: 'sender',
  created_at: '2026-11-19T08:00:00Z', content: `Message ${i + 1}. ${'A long line in a busy group. '.repeat(i % 4 + 1)}` }))
const entryOf = (consume: () => void): CapturedUnreadEntry => ({ chatId: 'group', consume, locator: {
  message_id: 'm20', message_seq: 20, first_call: null }, calls: 0 })
const pill = () => harness!.container.querySelector('[data-unread-above]')
const scroller = () => harness!.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!

const tailNotice = () => harness!.container.querySelector<HTMLElement>('[data-tail-notice]')

async function present(entry: CapturedUnreadEntry | null, viewVersion: number, jumpToUnreadEntry = vi.fn(async () => {})) {
  await renderWithAppProviders(harness!, <div style={{ height: 600, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, { chat: {
    chats: [group], activeChat: group, activeChatId: 'group', messages, unreadEntry: entry, jumpToUnreadEntry,
    messageWindow: { viewVersion, hasNewer: false, hasOlder: false, loading: null, change: 'latest' } as never } })
}

it.each([390, 1100])('ends the pill when the first unread is scrolled into a remounted scroller at width %i', async (width) => {
  await page.viewport(width, 700)
  harness = createReactHarness()
  const consume = vi.fn(), entry = entryOf(consume)
  await present(entry, 1)
  await until('the first unread is above the landed tail and the pill shows', () => !!pill())
  const first = scroller()
  await present(entry, 2)
  await until('the new view mounted its own scroller', () => scroller() !== first && !first.isConnected)
  // Scroll up the way a reader does, a screen at a time, until the first unread is on screen.
  const onScreen = () => {
    const row = scroller().querySelector<HTMLElement>('[data-msg-id="m20"]')?.getBoundingClientRect(), view = scroller().getBoundingClientRect()
    return !!row && row.bottom > view.top && row.top < view.bottom
  }
  await until('scrolling up brings the first unread on screen', () => {
    if (onScreen()) return true
    scroller().scrollTop -= 150
    return false
  })
  expect(scroller() !== first).toBe(true)
  await until('seeing the first unread ends the pill', () => !pill() && consume.mock.calls.length > 0)
})


it('counts arriving mentions below the reading viewport on the tail notice, which jumps to them, and clears them when seen', async () => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  await present(null, 1)
  await until('the message list has laid out', () => !!scroller() && scroller().scrollHeight > scroller().clientHeight)
  scroller().scrollTop = 0
  await until('the reader is above the last message', () => {
    const row = scroller().querySelector<HTMLElement>('[data-msg-id="m40"]')?.getBoundingClientRect()
    return !row || row.top >= scroller().getBoundingClientRect().bottom
  })
  const consume = vi.fn(), jump = vi.fn(async () => {})
  await present({ chatId: 'group', calls: 3, consume, locator: {
    message_id: 'm40', message_seq: 40, first_call: { message_id: 'm40', seq: 40 } } }, 1, jump)
  // One entry for one batch, its arrow towards the mentions: no 「↑」 pill for calls below.
  await until('the tail notice counts the mentions below', () => !!tailNotice()?.textContent?.includes('@3'))
  expect(tailNotice()?.textContent).toMatch(/↓$/)
  expect(pill()).toBeNull()
  tailNotice()!.click()
  expect(jump).toHaveBeenCalledTimes(1)
  expect(consume).not.toHaveBeenCalled()
  await until('scrolling down brings the mention on screen', () => {
    const row = scroller().querySelector<HTMLElement>('[data-msg-id="m40"]')?.getBoundingClientRect(), view = scroller().getBoundingClientRect()
    if (row && row.bottom > view.top && row.top < view.bottom) return true
    scroller().scrollTop += 150
    return false
  })
  await until('seeing the mention clears its count', () => !tailNotice()?.textContent?.includes('@3') && consume.mock.calls.length > 0)
  expect(pill()).toBeNull()
})
