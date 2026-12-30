import { act } from 'react'
import { useChatStoreHandle, type ChatStoreHandle } from '@/store/chatContext'
import { useChatAreaRosters } from '@/components/chat/useChatAreaRosters'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ChatHistoryWindow } from '@/store/chatHistoryWindow'
import { chat, createReactHarness, deferred, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/components/chat/useChatAreaRosters', { spy: true })
vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

// A reader resting at the bottom of a conversation is following it: a message that arrives there is read, never counted
// into 「N new messages ↓」. The panel runs against the real history window, which counts arrivals while it is told the
// reader is not following.
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

const frames = (n: number) => new Promise<void>((resolve) => { const step = (k: number) => k <= 0 ? setTimeout(resolve) : requestAnimationFrame(() => step(k - 1)); step(n) })
const rowsOf = (chatId: string) => Array.from({ length: 40 }, (_, i) => message({ id: `${chatId}-m${i + 1}`, seq: i + 1, chat_id: chatId, sender_user_id: 'sender',
  created_at: '2026-11-19T08:00:00Z', content: `Message ${i + 1}. ${'A long line in a busy group. '.repeat(i % 4 + 1)}` }))

function conversations(loadMessageAnchor?: (id: string) => Promise<void>) {
  const chats = { group: chat({ id: 'group', kind: 'group', name: 'Group' }), other: chat({ id: 'other', kind: 'group', name: 'Other' }) }
  const windows = { group: new ChatHistoryWindow(), other: new ChatHistoryWindow() }
  windows.group.reset('group', rowsOf('group'))
  windows.other.reset('other', rowsOf('other'))
  // The store hands the panel one stable setter per conversation.
  const follow = { group: (f: boolean | undefined) => { if (f !== undefined) windows.group.setFollowingTail(f) }, other: (f: boolean | undefined) => { if (f !== undefined) windows.other.setFollowingTail(f) } }
  let active: keyof typeof chats = 'group', height = 600
  const present = async () => {
    const snap = windows[active].getSnapshot()
    await renderWithAppProviders(harness!, <div style={{ height, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, { chat: {
      chats: Object.values(chats), activeChat: chats[active], activeChatId: active, messages: snap.messages, messageWindow: snap, setFollowingTail: follow[active], loadMessageAnchor } })
  }
  let rendered = Promise.resolve()
  for (const win of Object.values(windows)) win.subscribe(() => { rendered = rendered.then(present) })
  let seq = 41
  return {
    present, group: windows.group,
    rendered: () => rendered,
    open: async (id: keyof typeof chats, viewportHeight = height) => { active = id; height = viewportHeight; await present() },
    arrive: () => { const n = seq++; windows.group.update((rows) => [...rows, message({ id: `group-m${n}`, seq: n, chat_id: 'group', sender_user_id: 'agent',
      created_at: '2026-11-19T08:01:00Z', content: `Arrived ${n}. ${'Reply text. '.repeat(30)}` })]) },
    scroller: () => harness!.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!,
    gap() { const s = this.scroller(); return s.scrollHeight - s.clientHeight - s.scrollTop },
    notice: () => harness!.container.textContent?.match(/\d+ new messages? ↓/)?.[0] ?? null,
    counted: () => windows.group.getSnapshot().newMessageCount,
  }
}

it('mounts the first group message without running the panel roster again for the viewport', async () => {
  await page.viewport(480, 870)
  harness = createReactHarness()
  const room = chat({ id: 'first-arrival', kind: 'group', name: 'Group' })
  const history = new ChatHistoryWindow()
  history.reset(room.id)
  let store!: ChatStoreHandle['store']
  function Panel() {
    store = useChatStoreHandle().store
    return <ChatAreaPanel />
  }
  await renderWithAppProviders(harness, <div style={{ height: 600, display: 'flex', flexDirection: 'column' }}><Panel /></div>, {
    chat: { chats: [room], activeChat: room, activeChatId: room.id, messages: [], messageWindow: history.getSnapshot() },
  })
  await frames(4)
  // A real sibling hook counts panel executions, including a discarded render before commit.
  vi.mocked(useChatAreaRosters).mockClear()
  history.update([message({ id: 'first', chat_id: room.id, seq: 1, sender_user_id: 'peer', content: 'First arrival' })])
  const snapshot = history.getSnapshot()
  await act(async () => store.set({ ...store.get(), messages: snapshot.messages, messageWindow: snapshot }))
  await frames(4)
  await expect.element(page.getByText('First arrival')).toBeVisible()
  expect(useChatAreaRosters).toHaveBeenCalledTimes(1)
})

it('reads arrivals at the bottom without counting them', async () => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  const c = conversations()
  await c.present()
  await frames(4)
  for (let i = 0; i < 3; i++) { c.arrive(); await c.rendered(); await frames(3) }
  expect(c.gap()).toBeLessThan(2)
  expect(c.counted()).toBe(0)
  expect(c.notice()).toBeNull()
})

it('stays at the bottom when the newest message grows after it is painted (a picture decoding late)', async () => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  const c = conversations()
  await c.present()
  await frames(4)
  // The picture lands in a task between the arrival's paint and the list's next reading: the window that used to be
  // folded into the list's baseline, so the growth was never followed and the next arrival was counted.
  requestAnimationFrame(() => setTimeout(() => {
    const picture = document.createElement('div')
    picture.style.height = '320px'
    c.scroller().querySelector('[data-msg-id="group-m41"]')!.appendChild(picture)
  }))
  c.arrive(); await c.rendered(); await frames(4)
  expect(c.gap()).toBeLessThan(2)
  c.arrive(); await c.rendered(); await frames(3)
  expect(c.gap()).toBeLessThan(2)
  expect(c.counted()).toBe(0)
  expect(c.notice()).toBeNull()
})

it('follows again when a saved reading position restores onto the bottom', async () => {
  await page.viewport(1100, 900)
  harness = createReactHarness()
  const c = conversations()
  await c.present()
  await frames(4)
  // The reader rests just past the at-bottom threshold and leaves; the conversation comes back in a taller viewport, so
  // the saved row cannot sit at its offset and the restore settles on the bottom.
  c.scroller().scrollTop -= 120
  await frames(4)
  await c.open('other'); await frames(4)
  await c.open('group', 800); await frames(12)
  await new Promise((resolve) => setTimeout(resolve, 300)); await frames(4)
  expect(c.gap()).toBeLessThan(2)
  c.arrive(); await c.rendered(); await frames(4)
  expect(c.gap()).toBeLessThan(2)
  expect(c.counted()).toBe(0)
  expect(c.notice()).toBeNull()
})

it('keeps a saved row when an arrival extends the cached tail before anchor loading finishes', async () => {
  await page.viewport(1100, 800)
  harness = createReactHarness()
  const release = deferred<void>()
  const load = vi.fn(async (_id: string): Promise<void> => {
    await c.group.restoreAnchor(async () => {
      await release.promise
      return { messages: rowsOf('group'), hasNewer: true }
    })
  })
  const c = conversations(load)
  await c.present()
  await frames(4)
  c.scroller().scrollTop -= 360
  await frames(6)
  const offset = (row: HTMLElement) => row.getBoundingClientRect().top - c.scroller().getBoundingClientRect().top
  const saved = [...c.scroller().querySelectorAll<HTMLElement>('[data-msg-id]')].find(row =>
    row.getAttribute('aria-posinset') !== '1' && offset(row) + row.getBoundingClientRect().height > 0)!
  const top = offset(saved), id = saved.dataset.msgId!
  expect(c.gap()).toBeGreaterThan(80)

  await c.open('other')
  // Only the latest page is cached on the next visit. The saved row is on the previous page.
  const tail = rowsOf('group').map(row => ({ ...row, id: 'tail-' + row.seq, seq: row.seq + 40 }))
  c.group.reset('group', tail)
  await c.rendered()
  await c.open('group')
  await c.rendered()
  expect(load).toHaveBeenCalledExactlyOnceWith(id)
  expect(c.group.getSnapshot().loading).toBe('anchor')
  c.group.update(rows => [...rows, message({ id: 'next', seq: 81, chat_id: 'group', sender_user_id: 'peer', content: 'New arrival' })])
  await c.rendered()
  await frames(4)
  expect(c.group.getSnapshot().messages.at(-1)?.id).toBe('next')

  release.resolve(undefined)
  await load.mock.results[0]!.value
  await c.rendered()
  await frames(8)
  const restored = c.scroller().querySelector<HTMLElement>(`[data-msg-id="${id}"]`)
  expect(restored).not.toBeNull()
  expect(Math.abs(offset(restored!) - top)).toBeLessThanOrEqual(1)
  expect(c.gap()).toBeGreaterThan(80)
})

it('still counts arrivals for a reader who rests in history', async () => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  const c = conversations()
  await c.present()
  await frames(4)
  c.scroller().scrollTop -= 400
  await frames(4)
  c.arrive(); await c.rendered(); await frames(3)
  expect(c.gap()).toBeGreaterThan(80)
  expect(c.counted()).toBe(1)
  expect(c.notice()).toBe('1 new message ↓')
})
