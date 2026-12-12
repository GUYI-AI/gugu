import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { attachMentions } from '@/lib/messages/mentionWindow'
import { ChatHistoryWindow } from '@/store/chatHistoryWindow'
import { chat, createReactHarness, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const calls = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/readWriter', async original => ({ ...await original<object>(), writeRead: calls }))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))

const viewer = 'mention-fixture-account'
let harness: ReturnType<typeof createReactHarness>
let line: ReturnType<typeof attachMentions>
afterEach(() => {
  harness.cleanup()
  line.close()
  vi.restoreAllMocks()
  calls.mockClear()
})
const jump = () => harness.container.querySelector<HTMLButtonElement>('[data-unread-mention]')
const badge = () => jump()?.querySelector('[data-shape="count"]')?.textContent
const scroll = () => harness.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!
const target = (seq: number) => ({ id: 'id-' + seq, seq })
async function open(mobile: boolean, targets: number[], album?: number, kind: 'group' | 'topic' = 'group') {
  await page.viewport(mobile ? 375 : 936, mobile ? 812 : 665)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin'
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  const group = chat({ id: 'jump-' + targets[0] + mobile + kind, kind, source_chat_id: kind === 'topic' ? 'parent' : null, ...unread(0), last_read_seq: 140, next_message_seq: 141 })
  line = attachMentions(viewer, group.id, vi.fn())
  line.open({ seat: '207', rev: 0, floor: 0, more: false, items: targets.map(n => n === album ? { ...target(n), album: 'other:files' } : target(n)) }, 140)
  const history = new ChatHistoryWindow(viewer)
  const rows = (first: number, count: number) => Array.from({ length: count }, (_, i) => {
    const seq = first + i
    return message({ ...target(seq), chat_id: group.id, sender_user_id: 'other', content: 'An example message ' + seq,
      ...(album && Math.abs(seq - album) <= 1 ? { content_type: 'attachment', send_group_id: 'files', send_group_size: 3 } : {}),
      to_user_ids: targets.includes(seq) ? [seq % 2 ? viewer : '*'] : [] })
  })
  history.reset(group.id, rows(101, 40))
  const load = vi.fn(async (id: string) => {
    await history.restoreAnchor(async () => ({ messages: rows(Number(id.slice(3)) - 4, 13), hasNewer: true }))
    await paint()
  })
  const paint = () => renderWithAppProviders(harness, <ChatAreaPanel mobile={mobile} navigationTarget />, {
    auth: { id: viewer }, chat: {
      activeChat: group, activeChatId: group.id, chats: [group], messages: [...history.getSnapshot().messages],
      messageWindow: history.getSnapshot(), messageWindowReady: true, markMessageVisible: vi.fn(), loadMessageAnchor: load,
    },
  })
  await paint()
  await until('mention control', () => !!jump())
  return load
}

it.each([[true, 'group'], [false, 'group'], [true, 'topic'], [false, 'topic']] as const)(
  'reveals exact older rows on each press, independently of normal reads (phone: %s, %s)', async (mobile, kind) => {
  const load = await open(mobile, [5, 20, 45], undefined, kind)
  expect(badge()).toBe('3')
  expect(jump()!.getBoundingClientRect().width).toBe(mobile ? 44 : 40)
  expect(calls).not.toHaveBeenCalled()
  for (const [index, seq] of [5, 20, 45].entries()) {
    jump()!.click()
    await until('revealed ' + seq, () => !!harness.container.querySelector('[data-msg-id="id-' + seq + '"].msg-src-flash'))
    await until('remaining count', () => index === 2 ? !jump() : badge() === String(2-index))
    expect(calls).toHaveBeenNthCalledWith(index+1, expect.objectContaining({ seq: null, mentions: { seat: '207', items: [target(seq)], more: false } }))
  }
  expect(load.mock.calls.flat()).toEqual(['id-5', 'id-20', 'id-45'])
  expect(calls).toHaveBeenCalledTimes(3)
})

it('does not settle in the background; natural visibility can settle the second row first', async () => {
  const foreground = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  const load = await open(true, [101, 139])
  await until('tail painted', () => !!harness.container.querySelector('[data-msg-id="id-139"]'))
  expect(badge()).toBe('2')
  expect(calls).not.toHaveBeenCalled()
  foreground.mockRestore()
  document.dispatchEvent(new Event('visibilitychange'))
  await until('read the tail', () => badge() === '1')
  expect(calls).toHaveBeenCalledWith(expect.objectContaining({ mentions: { seat: '207', items: [target(139)], more: false } }))
  // The flow list mounts and anchors another slice at the top with each scroll.
  await until('scroll back through the slices', () => {
    scroll().scrollTop = 0
    return !!harness.container.querySelector('[data-msg-id="id-101"]')
  })
  scroll().scrollTop = 0
  await until('read the first item', () => !jump())
  expect(load).not.toHaveBeenCalled()
  expect(calls).toHaveBeenCalledTimes(2)
})

it('loads the called tile outside the window, flashes the album and acknowledges the original id', async () => {
  const load = await open(false, [20], 20)
  jump()!.click()
  await until('album lit', () => !!harness.container.querySelector('[data-msg-id="id-19"].msg-src-flash'))
  expect(load.mock.calls.flat()).toEqual(['id-20'])
  expect(calls).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seq: null,
    mentions: { seat: '207', items: [{ ...target(20), album: 'other:files' }], more: false } }))
})
