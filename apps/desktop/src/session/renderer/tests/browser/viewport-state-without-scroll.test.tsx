import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { observeRowPlacement, type RowPlacement } from '@/components/chat/messageSeen'
import type { CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { observeReadingTurn } from '@renderer/features/sessions/view/session-timeline-reading'
import { chat, createReactHarness, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
// The server's calls of the opening: m40 only.
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 99, readNextCalls: vi.fn(async (_chatId: string, after: number) => [40].filter(seq => seq > after)) }))

// @@@row-placement: state read from where a row sits in the view is right with no scroll at all — right after an opening
// lands, after content changes, after the view resizes. Every case here moves nothing by scrolling; each used to stay
// wrong until the reader nudged the list (a pill for a mention already on screen, shuxue 12-12).
let harness: ReturnType<typeof createReactHarness> | undefined
const cleanups: (() => void)[] = []
afterEach(() => { harness?.cleanup(); harness = undefined; for (const cleanup of cleanups.splice(0)) cleanup() })

const frames = (count: number) => new Promise<void>(resolve => {
  const step = (left: number) => left ? requestAnimationFrame(() => step(left - 1)) : resolve()
  step(count)
})

function box(height: number, rows: number, rowHeight = 100) {
  const scroller = document.createElement('div')
  scroller.style.cssText = `height:${height}px;overflow-y:auto`
  const content = document.createElement('div')
  for (let i = 0; i < rows; i++) {
    const row = document.createElement('div')
    row.dataset.msgId = `r${i}`
    row.style.height = `${rowHeight}px`
    content.append(row)
  }
  scroller.append(content)
  document.body.append(scroller)
  cleanups.push(() => scroller.remove())
  return { scroller, content, row: (i: number) => scroller.querySelector<HTMLElement>(`[data-msg-id="r${i}"]`) }
}

function follow(scroller: HTMLElement, id: string, absent: RowPlacement = 'below') {
  const seen: RowPlacement[] = []
  cleanups.push(observeRowPlacement(scroller, () => scroller.querySelector(`[data-msg-id="${id}"]`), () => absent, where => seen.push(where)))
  return { last: () => seen.at(-1) }
}

it('places a row as it is mounted, then as content grows above it and the view resizes, with no scroll', async () => {
  const { scroller, content, row } = box(300, 3)
  const placement = follow(scroller, 'r2')
  await until('a row already on screen is seen at once', () => placement.last() === 'seen')
  const above = document.createElement('div')
  above.style.height = '400px'
  content.prepend(above)
  await until('growth above pushes it below the view', () => placement.last() === 'below')
  expect(scroller.scrollTop).toBe(0)
  scroller.style.height = '700px'
  await until('a taller view shows it again', () => placement.last() === 'seen')
  row(2)!.remove()
  await until('an unmounted row is placed from the rest', () => placement.last() === 'below')
})

const group = chat({ id: 'group', kind: 'group', name: 'Group', ...unread(0), next_message_seq: 41 })
const messages = Array.from({ length: 40 }, (_, i) => message({ id: `m${i + 1}`, seq: i + 1, chat_id: 'group', sender_user_id: 'sender',
  created_at: '2026-11-19T08:00:00Z', content: `Message ${i + 1}.`, to_user_ids: i === 39 ? ['user-1'] : [] }))
const pill = () => harness!.container.querySelector('[data-unread-above]')

async function open(entry: CapturedUnreadEntry) {
  await renderWithAppProviders(harness!, <div style={{ height: 600, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, { chat: {
    chats: [group], activeChat: group, activeChatId: 'group', messages, unreadEntry: entry, unreadOpening: entry ? { chatId: entry.chatId, generation: entry.generation, readThrough: entry.locator.message_seq - 1 } : null, jumpToUnreadEntry: vi.fn(async () => {}),
    messageWindow: { viewVersion: 1, hasNewer: false, hasOlder: false, loading: null, change: 'latest' } as never } })
}

it.each([390, 1100])('an opening whose first unread is a mention already on screen shows no pill, with no scroll, at width %i', async (width) => {
  await page.viewport(width, 700)
  harness = createReactHarness()
  const consume = vi.fn()
  await open({ chatId: 'group', consume, calls: 1, generation: 1, locator: { message_id: 'm40', message_seq: 40, first_call: { message_id: 'm40', seq: 40 } } })
  const scroller = harness.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!
  const scrolled: number[] = []
  scroller.addEventListener('scroll', () => scrolled.push(scroller.scrollTop))
  // No pill in any frame, before the server answers or after.
  const pills: boolean[] = []
  let sampling = true
  const sample = () => { if (!sampling) return; pills.push(!!pill()); requestAnimationFrame(sample) }
  sample()
  await until('the opening lands on the tail and sees the mention', () => consume.mock.calls.length > 0)
  // From the landing on, nothing moves: every frame and every scroll event after it (the landing's own queued pin may
  // still be delivered) reads the landed position, and the pill is already right.
  const top = scroller.scrollTop
  const after = scrolled.length
  const tops: number[] = []
  for (let i = 0; i < 12; i++) { await frames(1); tops.push(scroller.scrollTop) }
  sampling = false
  expect(pill()).toBeNull()
  expect(pills.filter(Boolean)).toEqual([])
  expect(new Set([...tops, ...scrolled.slice(after)])).toEqual(new Set([top]))
})

it('the reading turn is the last one once the transcript shrinks to its end, with no scroll', async () => {
  const host = document.createElement('div')
  const scroller = document.createElement('div')
  scroller.dataset.chatScroll = ''
  scroller.style.cssText = 'height:300px;overflow-y:auto'
  const canvas = document.createElement('div')
  canvas.dataset.chatCanvas = ''
  canvas.style.height = '2000px'
  const row = document.createElement('div')
  row.dataset.itemId = 'a'
  row.style.height = '100px'
  canvas.append(row)
  scroller.append(canvas)
  host.append(scroller)
  document.body.append(host)
  cleanups.push(() => host.remove())
  const turns: (string | null)[] = []
  cleanups.push(observeReadingTurn(host, new Map([['a', 'first']]), turn => turns.push(turn), 'last'))
  // 800 stays a valid offset after the shrink: the browser clamps nothing, so no scroll event fires.
  scroller.scrollTop = 800
  await until('reading mid-transcript', () => turns.at(-1) === null)
  const reads = turns.length
  canvas.style.height = '1100px'
  await until('a shrink that leaves the reader at the end reads the last turn', () => turns.at(-1) === 'last')
  expect(turns.length).toBeGreaterThan(reads)
})
