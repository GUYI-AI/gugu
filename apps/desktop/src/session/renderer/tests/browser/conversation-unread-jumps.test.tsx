import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ChatMessagePosition } from '@gugu/core/shared/types/chat'
import type { MentionAttention, MentionJumpTarget } from '@/lib/messages/mentionJumpSource'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { ChatHistoryWindow } from '@/store/chatHistoryWindow'
import { i18n } from '@/i18n/runtime'
import { chat, createReactHarness, deferred, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const mentionFixture = vi.hoisted(() => ({ current: null as MentionAttention | null }))
vi.mock('@/lib/messages/mentionJumpSource', async original => ({
  ...await original<object>(), useConversationMentionAttention: (_account: string, _chat: string, active: boolean) => active ? mentionFixture.current : null,
}))

vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))

const group = chat({ id: 'unread-jump-fixture', kind: 'group', name: '设计对照群', avatar: null, ...unread(0), next_message_seq: 341 })
const target = (seq: number): ChatMessagePosition => ({ message_id: `m${seq}`, seq })
const newsAnchor = target(301)
const noOp = () => {}
const baseEntry: CapturedUnreadEntry = {
  chatId: group.id, locator: { message_id: newsAnchor.message_id, message_seq: newsAnchor.seq, first_call: null },
  count: 18, consume: noOp,
}
// The design shows three mentions in the already loaded tail window. The separate
// functional case keeps older markers outside it and exercises the history fetch.
const visualMentions = [304, 308, 312] as const
const olderMentions = [120, 260, 295] as const
const messageText = ['这条消息用于验证聊天布局。', '修完后等定向测试通过。', '请把暗色的图也放一起。', '我们按刚定稿的样式核对。']
const rowsBetween = (first: number, last: number, calls: readonly number[]) => Array.from({ length: last - first + 1 }, (_, index) => {
  const seq = first + index
  return message({ id: target(seq).message_id, seq, chat_id: group.id, sender_user_id: ['contributor', 'designer', 'tester'][seq % 3],
    created_at: new Date(Date.UTC(2026, 11, 10, 1, 12) + seq * 31_000).toISOString(),
    content: calls.includes(seq) ? '@我 请核对这条消息。' : messageText[seq % messageText.length],
    to_user_ids: calls.includes(seq) ? [seq % 2 ? '*' : 'unread-fixture-account'] : [],
  })
})
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(async () => {
  harness?.cleanup(); harness = undefined
  mentionFixture.current = null
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  await i18n.changeLanguage('en-US')
})
const news = () => harness!.container.querySelector<HTMLButtonElement>('[data-unread-above]')
const mention = () => harness!.container.querySelector<HTMLButtonElement>('[data-unread-mention]')
const badge = () => mention()?.querySelector<HTMLElement>('[data-shape="count"]')
const row = (seq: number) => harness!.container.querySelector<HTMLElement>(`[data-msg-id="m${seq}"]`)
const scroll = () => harness!.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')
const elementInView = (item: HTMLElement | null) => {
  const a = item?.getBoundingClientRect(), b = scroll()?.getBoundingClientRect()
  return !!a && !!b && a.bottom > b.top && a.top < b.bottom
}

function createSurface(mobile: boolean, theme: 'light' | 'dark', opts: { acknowledged?: ChatMessagePosition[]; missing?: boolean; hold?: Promise<void>; visual?: boolean; natural?: boolean; album?: 'visible' | 'missing' | 'revoked-anchor' } = {}) {
  harness = createReactHarness()
  harness.container.className = `gugu-skin em${theme}`
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)'
  const history = new ChatHistoryWindow('unread-fixture-account')
  const initialTargets: MentionJumpTarget[] = opts.album
    ? [{ ...target(308), anchor: target(307) }, target(315)]
    : (opts.natural ? [303, 339] : opts.visual ? visualMentions : olderMentions).map(target)
  let targets = initialTargets
  const settled = new Set<string>()
  const calls = opts.album ? [308] : initialTargets.map(({ seq }) => seq)
  const opening = rowsBetween(301, 340, calls)
  const albumIds = [307, 308, 309]
  history.reset(group.id, opts.album ? opening
    .filter(item => opts.album !== 'missing' || item.seq !== 308)
    .map(item => albumIds.includes(item.seq) ? {
      ...item, sender_user_id: 'designer', content_type: 'attachment' as const, send_group_id: 'mock-upload-set', send_group_size: 3,
      retracted_at: opts.album === 'revoked-anchor' && item.seq === 307 ? item.created_at : null,
    } : item) : opening)
  let hold = opts.hold
  let unreadEntry: CapturedUnreadEntry | null = baseEntry
  let scopeVisible = true
  let syntheticCount: number | undefined
  const ordinaryRead = vi.fn()
  const toast = vi.fn()
  const load = vi.fn(async (id: string) => {
    if (hold) { const waiting = hold; hold = undefined; await waiting }
    if (opts.missing) throw new Error('Synthetic marker is not visible')
    const seq = Number(id.slice(1))
    await history.restoreAnchor(async () => ({ messages: rowsBetween(seq - 20, seq + 20, calls), hasNewer: true }))
    await paint()
  })
  const acknowledge = vi.fn(async (one: ChatMessagePosition) => {
    if (settled.has(one.message_id)) return
    settled.add(one.message_id)
    opts.acknowledged?.push(one)
    targets = targets.filter(item => item.message_id !== one.message_id)
    await paint()
  })
  const latest = vi.fn(async () => {
    await history.load('latest', async () => rowsBetween(301, 340, calls))
    await paint()
  })
  const paint = () => {
    mentionFixture.current = { oldest: targets[0] ?? null, count: syntheticCount ?? targets.length, head_seq: opts.visual ? null : 0, acknowledge }
    return renderWithAppProviders(harness!, <ChatAreaPanel mobile={mobile} hidden={!scopeVisible} navigationTarget />, {
      auth: { id: 'unread-fixture-account' }, toast,
      chat: {
        activeChat: group, activeChatId: group.id, chats: [group], messages: [...history.getSnapshot().messages],
        messageWindow: history.getSnapshot(), messageWindowReady: true,
        unreadEntry, jumpToUnreadEntry: async viewport => {
          const entry = unreadEntry
          if (!entry) return
          await requestUnreadMessageReveal(entry, () => scopeVisible, viewport)
          unreadEntry = null
          await paint()
        },
        markMessageVisible: ordinaryRead, loadMessageAnchor: load, returnToLatestMessages: latest,
      },
    })
  }
  return {
    paint, acknowledge, load, latest, ordinaryRead, toast,
    async state(newsCount: number, mentionCount: number) {
      unreadEntry = newsCount ? { ...baseEntry, count: newsCount } : null
      targets = mentionCount ? initialTargets : []
      syntheticCount = mentionCount > 3 ? mentionCount : undefined
      await paint()
    },
    async hide() { scopeVisible = false; await paint() },
    async show() { scopeVisible = true; await paint() },
  }
}
const strokeInCssPixels = (element: SVGGraphicsElement) => Number.parseFloat(getComputedStyle(element).strokeWidth)
  * (element.getScreenCTM()?.a ?? 0)
const expectControls = async (showNews: boolean, showMention: boolean) => {
  await until('the requested jump controls have been placed', () => !!news() === showNews && !!mention() === showMention)
}
const frames = [
  { layout: 'phone', width: 485, height: 896, mobile: true, theme: 'dark' },
  { layout: 'phone', width: 485, height: 896, mobile: true, theme: 'light' },
  { layout: 'desk', width: 936, height: 665, mobile: false, theme: 'dark' },
  { layout: 'desk', width: 936, height: 665, mobile: false, theme: 'light' },
] as const

describe('the real conversation jump surface', () => {
  it.each(frames)('has two independent controls in $layout $theme', async ({ width, height, mobile, theme }) => {
    await page.viewport(width, height)
    await i18n.changeLanguage('zh-CN')
    document.documentElement.dataset.theme = theme
    const view = createSurface(mobile, theme, { visual: true })
    await view.paint()
    let normalWidth = 0
    for (const [state, n, at] of [['both', 18, 3], ['news', 18, 0], ['at', 0, 3], ['many', 1000, 101], ['empty', 0, 0]] as const) {
      await view.state(n, at)
      await expectControls(n > 0, at > 0)
      if (n > 0) {
        const el = news()!
        expect(el.textContent).toBe(n > 99 ? '99+ 条新消息' : '18 条新消息')
        expect(el.querySelector('[data-shape="count"]')).toBeNull()
        expect(el.getBoundingClientRect().height).toBe(mobile ? 32 : 28)
        expect(strokeInCssPixels(el.querySelector<SVGPathElement>('svg path')!)).toBeCloseTo(.875, 3)
        if (state === 'both') normalWidth = el.getBoundingClientRect().width
        if (state === 'many') expect(el.getBoundingClientRect().width).toBeGreaterThan(normalWidth)
      }
      if (at > 0) {
        const el = mention()!, rect = el.getBoundingClientRect(), countRect = badge()!.getBoundingClientRect()
        expect(rect.width).toBe(mobile ? 48 : 40)
        expect(rect.height).toBe(rect.width)
        expect(Math.abs((rect.left + rect.width / 2) - (countRect.left + countRect.width / 2))).toBeLessThan(1)
        expect(Math.abs(rect.top - (countRect.top + countRect.height / 2))).toBeLessThan(1)
        expect(badge()!.textContent).toBe(at > 99 ? '99+' : String(at))
        expect(el.querySelector('svg')?.getAttribute('width')).toBe('16')
        expect(el.querySelector('svg circle')?.getAttribute('r')).toBe('4')
        expect(el.querySelector('svg path')?.getAttribute('d')).toBe('M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8')
        expect(strokeInCssPixels(el.querySelector<SVGPathElement>('svg path')!)).toBeCloseTo(.875, 3)
        const composer = harness!.container.querySelector<HTMLElement>('[data-chat-composer]')
        expect(composer?.getBoundingClientRect().top).toBeGreaterThan(rect.bottom)
        if (n > 0) expect(Math.abs(news()!.getBoundingClientRect().right - rect.right)).toBeLessThan(1)
      }
    }
  })

  it('keeps @s after a normal new-messages action, then acknowledges each exact oldest row once, including a row outside the window', async () => {
    await page.viewport(936, 665)
    await i18n.changeLanguage('en-US')
    const acknowledgements: ChatMessagePosition[] = []
    const gate = deferred<void>()
    const view = createSurface(false, 'light', { acknowledged: acknowledgements, hold: gate.promise })
    await view.paint()
    await expectControls(true, true)
    await page.getByRole('button', { name: '18 new messages' }).click()
    await expectControls(false, true)
    expect(acknowledgements).toEqual([])
    expect(badge()?.textContent).toBe('3')
    expect(row(260)).toBeNull()
    for (const [seq, remaining] of [[120, 2], [260, 1], [295, 0]] as const) {
      const control = mention()!
      control.focus()
      await userEvent.keyboard('{Enter}')
      if (remaining === 2) {
        await until('the first exact jump is in flight', () => view.load.mock.calls.length === 1)
        await userEvent.keyboard('{Enter}')
        expect(view.load).toHaveBeenCalledOnce()
        expect(acknowledgements).toEqual([])
        gate.resolve()
      }
      await until(`the exact m${seq} marker arrived and decremented one time`, () =>
        acknowledgements.at(-1)?.seq === seq && (remaining ? badge()?.textContent === String(remaining) : !mention()))
      expect(elementInView(row(seq))).toBe(true)
      await until(`the completed explicit jump highlights m${seq}`, () => !!row(seq)?.classList.contains('msg-src-flash'))
      if (remaining === 2) {
        await page.getByTestId('chat-tail-notice').click()
        await until('ordinary return to latest settled', () => view.latest.mock.calls.length === 1 && !row(120))
        expect(badge()?.textContent).toBe('2')
        expect(acknowledgements).toEqual([target(120)])
      }
    }
    expect(acknowledgements).toEqual([target(120), target(260), target(295)])
    expect(new Set(view.acknowledge.mock.calls.map(([p]) => p.message_id))).toEqual(new Set(['m120', 'm260', 'm295']))
    expect(view.load.mock.calls.map(([id]) => id)).toEqual(['m120', 'm260', 'm295'])
    await until('the final full-row highlight fades out', () => !row(295)?.classList.contains('msg-src-flash'))
  })

  it.each([false, true])('naturally settles a later @ first, then manual scrolling settles the older @ (phone=%s)', async mobile => {
    await page.viewport(mobile ? 485 : 936, mobile ? 896 : 665)
    const seen: ChatMessagePosition[] = []
    const view = createSurface(mobile, 'light', { natural: true, acknowledged: seen })
    await view.paint()
    await until('the later @ entered the viewport naturally', () => seen[0]?.seq === 339 && badge()?.textContent === '1')
    expect(elementInView(row(339))).toBe(true)
    expect(elementInView(row(303))).toBe(false)
    expect(view.load).not.toHaveBeenCalled()
    await view.hide()
    expect(mention()).toBeNull()
    // React may keep a covered list mounted; it must not accept an observer report.
    if (scroll()) scroll()!.scrollTop = 0
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(seen).toEqual([target(339)])
    await view.show()
    await until('the visible list is ready', () => !!scroll() && !!mention())
    scroll()!.scrollTop = 0
    await until('the earlier @ entered the viewport by manual scroll', () => seen[1]?.seq === 303 && !mention())
    expect(elementInView(row(303))).toBe(true)
    expect(seen).toEqual([target(339), target(303)])
    expect(view.load).not.toHaveBeenCalled()
  })

  it('keeps the @ button while Gugu is in the background, and settles the @ on screen only once it is back', async () => {
    await page.viewport(936, 665)
    const foreground = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    const view = createSurface(false, 'light', { natural: true })
    await view.paint()
    await until('the later @ is on screen', () => elementInView(row(339)))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(badge()?.textContent).toBe('2')
    expect(view.acknowledge).not.toHaveBeenCalled()
    foreground.mockRestore()
    document.dispatchEvent(new Event('visibilitychange'))
    await until('returning settles the @ on screen', () => badge()?.textContent === '1')
    expect(view.acknowledge.mock.calls.map(([p]) => p.message_id)).toEqual(['m339'])
  })

  it('acknowledges the exact album member only after its genuinely rendered lead is visible', async () => {
    await page.viewport(936, 665)
    const seen: ChatMessagePosition[] = []
    const view = createSurface(false, 'light', { album: 'visible', acknowledged: seen })
    await view.paint()
    await expectControls(true, true)
    await page.getByRole('button', { name: /oldest mention/i }).click()
    await until('the actual lead is shown and the album is counted once', () => badge()?.textContent === '1' && elementInView(row(307)))
    expect(seen).toEqual([target(308)])
    await until('the completed explicit album jump highlights the lead', () => !!row(307)?.classList.contains('msg-src-flash'))
    expect(row(308)).toBeNull()
  })

  it.each(['missing', 'revoked-anchor'] as const)('does not settle against an album with a %s real target', async album => {
    await page.viewport(485, 896)
    const view = createSurface(true, 'dark', { album })
    await view.paint()
    await expectControls(true, true)
    await page.getByRole('button', { name: /oldest mention/i }).click()
    await until('an incomplete album is explicitly not accepted', () => view.toast.mock.calls.length > 0)
    expect(view.acknowledge).not.toHaveBeenCalled()
    expect(badge()?.textContent).toBe('2')
    expect(row(307)?.classList.contains('msg-src-flash')).toBe(false)
  })

  it('does not settle an @ jump after its surface has been left', async () => {
    await page.viewport(936, 665)
    const gate = deferred<void>()
    const view = createSurface(false, 'light', { hold: gate.promise })
    await view.paint()
    await expectControls(true, true)
    await page.getByRole('button', { name: /oldest mention/i }).click()
    await until('the scroll restore is in flight', () => view.load.mock.calls.length === 1)
    await view.hide()
    gate.resolve()
    await view.load.mock.results[0].value
    expect(view.acknowledge).not.toHaveBeenCalled()
    expect(mention()).toBeNull()
  })

  it('does not acknowledge a missing @, decrement it, or fall forward to a different row', async () => {
    await page.viewport(485, 896)
    const view = createSurface(true, 'dark', { missing: true })
    await view.paint()
    await expectControls(true, true)
    await page.getByRole('button', { name: /oldest mention/i }).click()
    await until('the exact jump fails and unlocks', () => view.load.mock.calls.length > 0 && !mention()?.hasAttribute('aria-busy'))
    expect(view.acknowledge).not.toHaveBeenCalled()
    expect(badge()?.textContent).toBe('3')
    expect(harness!.container.querySelector('.msg-src-flash')).toBeNull()
  })
})
