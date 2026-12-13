import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import type { CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { chat, createReactHarness, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
// The server's calls of the opening, as present() sets them from its entry: none for a plain unread entry, its first
// call for an opening with a mention.
const server = vi.hoisted(() => ({ calls: [] as number[] }))
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 99, readNextCalls: vi.fn(async (_chatId: string, after: number) => server.calls.filter(seq => seq > after)) }))

// The 「↑ 新消息」 entry belongs to one opening, and the opening ends on the surface that presents it. On the desktop a group
// is a block of the session page: opening another group from the sidebar closes the block while the account's own observer of
// the first group lives on, so nothing but the presenting surface knows the reader left (the entry used to come back on return).
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined; server.calls = [] })

const group = chat({ id: 'group', kind: 'group', name: 'Group', ...unread(0), next_message_seq: 41 })
const messages = Array.from({ length: 40 }, (_, i) => message({ id: `m${i + 1}`, seq: i + 1, chat_id: 'group', sender_user_id: 'sender',
  created_at: '2026-11-19T08:00:00Z', content: `Message ${i + 1}. ${'A long line in a busy group. '.repeat(i % 4 + 1)}` }))
// Each entry is an opening of its own: a generation no other test's opening has.
let generations = 0
const entryOf = (consume: () => void): CapturedUnreadEntry => ({ chatId: 'group', consume, locator: {
  message_id: 'm1', message_seq: 1, first_call: null }, calls: 0, generation: ++generations })
const pill = () => harness!.container.querySelector('[data-unread-above]')
const settled = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))

async function present(entry: CapturedUnreadEntry, view: { hidden?: boolean; strict?: boolean; gone?: boolean; mobile?: boolean } = {}) {
  server.calls = entry?.locator.first_call ? [entry.locator.first_call.seq] : []
  const panel = view.gone ? null : <div style={{ height: 600, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel hidden={view.hidden} mobile={view.mobile} /></div>
  await renderWithAppProviders(harness!, view.strict ? <StrictMode>{panel}</StrictMode> : panel, { chat: {
    chats: [group], activeChat: group, activeChatId: 'group', messages, unreadEntry: entry, unreadOpening: entry ? { chatId: entry.chatId, generation: entry.generation, readThrough: entry.locator.message_seq - 1 } : null, jumpToUnreadEntry: vi.fn(async () => {}) } })
}

it.each([
  { leave: 'the block closes', view: { gone: true } },
  { leave: 'the surface is hidden', view: { hidden: true } },
])('ends the opening\'s entry when $leave', async ({ view }) => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  const consume = vi.fn(), entry = entryOf(consume)
  await present(entry)
  await until('the first unread is above the landed tail and the pill shows', () => !!pill())
  await settled()
  expect(harness.container.querySelector('[data-unread-mention]')).toBeNull()
  expect(consume).not.toHaveBeenCalled()
  await present(entry, view)
  await until('leaving the conversation consumes the entry', () => consume.mock.calls.length > 0)
  expect(consume).toHaveBeenCalledOnce()
})

it('keeps the entry through a StrictMode remount of the same opening', async () => {
  await page.viewport(1100, 700)
  harness = createReactHarness()
  const consume = vi.fn()
  await present(entryOf(consume), { strict: true })
  await until('the pill shows', () => !!pill())
  await settled()
  expect(consume).not.toHaveBeenCalled()
})

it.each([1100, 375])('points to an unmounted mention above, then clears its count on the first press at %ipx', async width => {
  await page.viewport(width, 700)
  harness = createReactHarness()
  const call = { message_id: 'm7', seq: 7 }
  const entry = { ...entryOf(vi.fn()), calls: 1, locator: { message_id: call.message_id, message_seq: call.seq, first_call: call } }
  await present(entry, { mobile: width === 375 })
  const viewport = harness.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!
  const mention = () => harness!.container.querySelector('[data-unread-mention]')
  const row = () => viewport.querySelector('[data-msg-id="m7"]')
  await until('mention at the loaded tail', () => !!mention() && !!viewport.querySelector('[data-msg-id="m40"]'))
  await untilStable('mounted range', () => [viewport.scrollTop, viewport.scrollHeight, mention()?.textContent])
  expect(row()).toBeNull()
  const before = mention()?.textContent
  await page.getByRole('button', { name: /mention of you/ }).click()
  await until('mention reached', () => !!row() && !mention()?.hasAttribute('aria-busy'))
  const target = row()!.getBoundingClientRect(), view = viewport.getBoundingClientRect()
  expect(target.bottom).toBeGreaterThan(view.top)
  expect(target.top).toBeLessThan(view.bottom)
  expect.soft(before).toContain('↑')
  expect(mention()).toBeNull()
})

for (const mention of [false, true]) {
  it.each([375, 1100])(`keeps the ${mention ? 'mention' : 'unread'} jump and dismiss on one surface at %ipx`, async width => {
    await page.viewport(width, 700)
    harness = createReactHarness()
    const consume = vi.fn(), call = { message_id: 'm7', seq: 7 }
    const entry = mention ? { ...entryOf(consume), calls: 1, locator: { message_id: call.message_id, message_seq: call.seq, first_call: call } } : entryOf(consume)
    await present(entry, { mobile: width === 375 })
    await until('both actions are present', () => !!pill() && pill()!.hasAttribute('data-unread-mention') === mention)
    const jump = pill() as HTMLButtonElement
    const close = harness.container.querySelector<HTMLButtonElement>('[data-unread-dismiss]')!
    const a = jump.getBoundingClientRect(), b = close.getBoundingClientRect()
    expect.soft(b.height).toBe(a.height)
    if (width === 375) expect.soft(Math.min(a.width, a.height, b.width, b.height)).toBeGreaterThanOrEqual(44)
    expect.soft(b.top + b.height / 2).toBe(a.top + a.height / 2)
    expect.soft(b.left).toBe(a.right)
    expect.soft(getComputedStyle(close).backgroundColor).toBe(getComputedStyle(jump).backgroundColor)
    expect.soft(getComputedStyle(close).color).toBe(getComputedStyle(jump).color)
    expect.soft(getComputedStyle(close).borderColor).toBe(getComputedStyle(jump).borderColor)
    jump.focus()
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(close)
    expect(close.getAttribute('aria-label')).toBe('Dismiss new messages')
    await userEvent.keyboard('{Enter}')
    expect(consume).toHaveBeenCalledOnce()
  })
}
