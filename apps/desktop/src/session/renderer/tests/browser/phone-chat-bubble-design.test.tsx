import { act, createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ReadReceiptRing } from '@/components/chat/MessageBubbleChrome'
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle'
import { LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { ThemeProvider } from '@/store/theme'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import type { ConversationSnapshot } from '@/store/chatWindowCache'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { bindMembers } from '../../../../../../../tests/support/rosterCells'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

vi.mock('@/lib/chat', async original => ({
  ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble'),
}))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))

const originalLocale = getLocaleSnapshot().preference
const originalTheme = readThemePreference()
const capture = import.meta.env.VITE_MOBILE_READ_TICK_CAPTURE
type SenderCase = { locale: 'en-US' | 'zh-CN'; names: readonly string[] }
const words = '试样已经放到工作台上，明天上午一起检查颜色和尺寸。标签纸装在蓝色信封里，核对完请留言。'
let harness: ReturnType<typeof createReactHarness> | undefined
let unbindRoster: (() => void) | undefined
let writeRows: ReturnType<typeof chatWindowStub>['write']

afterEach(() => {
  harness?.cleanup()
  unbindRoster?.()
  unbindRoster = undefined
  document.documentElement.removeAttribute('data-phone-root')
  setLocalePreference(originalLocale)
  writeThemePreference(originalTheme)
})

async function mount(theme: 'light' | 'dark', width: number, longText = words.repeat(2), senders?: SenderCase) {
  await page.viewport(width, 704)
  writeThemePreference(theme)
  setLocalePreference(senders?.locale ?? 'zh-CN')
  harness = createReactHarness()
  const active = chat({ id: 'receipt-layout', kind: 'group', name: '样品协调' })
  const members = ['user-1', 'qa-reader']
  const state = chatWindowStub()
  writeRows = state.write
  const snapshots = new WeakMap<ConversationSnapshot, ConversationSnapshot>()
  const conversations: typeof state.conversations = {
    ...state.conversations,
    read: (...args) => {
      const snapshot = state.conversations.read(...args)
      const existing = snapshots.get(snapshot)
      if (existing) return existing
      const seeded = { ...snapshot, memberReadSeqs: { 'qa-reader': 12 } }
      snapshots.set(snapshot, seeded)
      return seeded
    },
  }
  const extra = (senders?.names ?? []).map((name, i) => {
    const id = `extra-${i}`
    return { id, identity: displayIdentity(id, { display_name: name }), message: message({
      id, chat_id: active.id, seq: 2 + i, sender_user_id: id,
      content: senders?.locale === 'en-US' ? 'Sample received.' : '收到样品，谢谢。',
      created_at: `2026-11-21T07:5${i}:00Z`,
    }) }
  })
  members.push(...extra.map(row => row.id))
  // Who sits in the group comes from its roster cell (@@@roster-cell).
  unbindRoster = bindMembers('user-1', { [active.id]: members })
  state.write(active.id, () => [
    ...extra.map(row => row.message),
    message({ id: 'incoming', chat_id: active.id, seq: 10, sender_user_id: 'qa-reader', content: '资料收到了，谢谢。', created_at: '2026-11-21T08:00:00Z' }),
    ...['收到。', longText].map((content, index) => message({
      id: ['short-outgoing', 'long-outgoing'][index], chat_id: active.id, seq: 11 + index,
      sender_user_id: 'user-1', is_mine: true, to_user_ids: ['qa-reader'], readers: ['qa-reader'], content,
      created_at: '2026-11-21T08:01:00Z',
    })),
  ])
  // The app marks <html> for a phone with the shell (@@@phone-root); a lifted bubble copy outside the shell is styled from it.
  document.documentElement.setAttribute('data-phone-root', '')
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
      style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--bg)' }}>
      <PhoneChatPage ref={createRef<PhoneChatPageHandle>()} mobile shown enabled desktopShown={false} place={active.id} onBack={() => {}}>
        <div className="flex min-h-0 min-w-0 flex-[1_1_auto]">
          <ChatAreaPanel imPage chatId={active.id} mobile navigationTarget onBack={() => {}} />
        </div>
      </PhoneChatPage>
    </PhoneViewportShell>
  </LocalizationProvider></ThemeProvider>, {
    auth: { id: 'user-1', avatarUrl: '' }, contacts: {},
    chat: { ...state, conversations, activeChat: active, activeChatId: active.id, chats: [active],
      identitiesById: { 'user-1': displayIdentity('user-1', { display_name: '测试本人' }), 'qa-reader': displayIdentity('qa-reader', { display_name: '周晓' }), ...Object.fromEntries(extra.map(row => [row.id, row.identity])) } },
  })
  const host = harness.container
  await until('the full read check on a laid-out group row', () => !!host.querySelector('[data-msg-id="long-outgoing"][data-laid-out] [data-testid="message-read-receipt"] [fill="var(--live)"]'))
  await document.fonts.ready
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  return host
}

it.each([
  { theme: 'light', width: 390 }, { theme: 'dark', width: 390 },
  { theme: 'light', width: 347 }, { theme: 'dark', width: 347 },
] as const)('$theme at $width px: a full bubble keeps the blue check visible and the short receipt stays beside it', async ({ theme, width }) => {
  const host = await mount(theme, width)
  const shell = host.querySelector('[data-phone-shell]')!.getBoundingClientRect()
  const short = host.querySelector('[data-msg-id="short-outgoing"]')!
  const long = host.querySelector('[data-msg-id="long-outgoing"]')!
  const shortMark = short.querySelector<HTMLElement>('[data-testid="message-read-receipt"]')!
  const longMark = long.querySelector<HTMLElement>('[data-testid="message-read-receipt"]')!
  const shortBubble = short.querySelector('[data-message-bubble]')!.getBoundingClientRect()
  const longBubbleNode = long.querySelector<HTMLElement>('[data-message-bubble]')!
  const longBubble = longBubbleNode.getBoundingClientRect()
  const longInk = longMark.querySelector('svg')!.getBoundingClientRect()
  const shortInk = shortMark.querySelector('svg')!.getBoundingClientRect()
  expect(longMark.querySelectorAll('svg circle')).toHaveLength(1)
  expect(longMark.querySelector('svg circle[fill="var(--live)"]')?.getAttribute('r')).toBe('8')
  expect(longMark.querySelector('svg path')?.getAttribute('d')).toBe('m4.6 8.2 2.2 2.2 4.6-4.6')
  if (capture) {
    const path = '__screenshots__/mobile-outgoing-read-tick/' + capture + '/' + theme + '-' + width
    await page.screenshot({ path: path + '.png', animations: 'disabled', caret: 'hide' })
    await page.screenshot({ path: path + '-short.png', element: short as HTMLElement, animations: 'disabled', caret: 'hide' })
  }
  expect.soft(getComputedStyle(longBubbleNode).backgroundColor, 'uses the real phone bubble skin').not.toBe('rgba(0, 0, 0, 0)')
  expect.soft(shell.width).toBe(width)
  expect.soft(getComputedStyle(longBubbleNode).padding).toBe('6px 10px')
  expect.soft(getComputedStyle(longBubbleNode.querySelector('.phone-bubble-tail')!).display, 'a bubble has no tail').toBe('none')
  expect.soft(getComputedStyle(longBubbleNode.querySelector('.gg-md p')!).textAlign).toBe('start')
  const time = longBubbleNode.querySelector('.msg-time')!
  // D1.5.2 group transcript: --t-time / --l-time are 10px / 14px. The independent 16px receipt checks below still apply.
  expect.soft(getComputedStyle(time).fontSize).toBe('10px')
  expect.soft(getComputedStyle(time).lineHeight).toBe('14px')
  const referenceColor = document.createElement('span')
  referenceColor.style.color = 'var(--muted-fg)'
  longBubbleNode.append(referenceColor)
  expect.soft(getComputedStyle(time).color).toBe(getComputedStyle(referenceColor).color)
  referenceColor.remove()
  expect.soft(parseFloat(longBubbleNode.style.getPropertyValue('inline-size'))).toBeLessThanOrEqual(width - 102)
  expect.soft(shortBubble.right).toBe(longBubble.right)
  expect.soft(shortInk.right).toBeLessThan(shortBubble.left)
  expect.soft(longBubble.width).toBeGreaterThan(shortBubble.width)
  expect.soft(longInk.width).toBe(16)
  expect.soft(longMark.querySelector('[fill="var(--live)"]')!.getAttribute('r')).toBe('8')
  expect.soft(getComputedStyle(longBubbleNode).getPropertyValue('-webkit-font-smoothing')).toBe('auto')
  expect.soft(longInk.left, 'entire read glyph stays within the viewport').toBeGreaterThanOrEqual(shell.left)
  expect.soft(longBubble.left - longInk.right, 'the 16px full-read glyph has the signed 4px gap').toBe(4)
  expect.soft(longBubble.bottom - longInk.bottom, 'the full-read glyph rises the signed 8px from the bubble baseline').toBe(8)
  expect.soft(longMark.getBoundingClientRect().left, 'keep the entire existing tap target usable').toBeGreaterThanOrEqual(shell.left)
  expect(longMark.contains(document.elementFromPoint(longInk.left + 1, longInk.y + longInk.height / 2))).toBe(true)
})

it('keeps the signed bubble padding in the real mobile group', async () => {
  const host = await mount('light', 390)
  const row = host.querySelector('[data-msg-id="long-outgoing"]')!
  const bubble = row.querySelector('[data-message-bubble]')!
  expect(getComputedStyle(bubble).padding).toBe('6px 10px')
  expect(getComputedStyle(row).paddingBottom).toBe('0px')
  expect(getComputedStyle(bubble).fontSize).toBe('15px')
})

function renderedTextLines(body: Element) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const lines = new Map<number, string>()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    for (let index = 0; index < text.length; index++) {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const top = Math.round(range.getBoundingClientRect().top * 64) / 64
      lines.set(top, (lines.get(top) ?? '') + text[index])
    }
  }
  return [...lines.values()]
}

it.each([347, 390])('%s px: fitting keeps the original longest line instead of rewrapping to the narrowest same-line-count bubble', async width => {
  const host = await mount('light', width, '请帮我确认一下设备当前登录的是哪个账号')
  const bubble = host.querySelector<HTMLElement>('[data-msg-id="long-outgoing"] [data-message-bubble]')!
  const body = bubble.querySelector('.gg-md')!
  const fitted = bubble.style.getPropertyValue('inline-size')
  const fittedLines = renderedTextLines(body)
  bubble.style.removeProperty('inline-size')
  const originalLines = renderedTextLines(body)
  bubble.style.setProperty('inline-size', fitted)
  expect(fittedLines).toEqual(originalLines)
})

it('a fitted bubble drawn again in another style keeps its fitted width', async () => {
  // The number does not fit beside the words: both lines end well before the bubble's full width.
  const host = await mount('light', 347, '请核对这个编号 QWERTYUIOPASDFGHJ')
  const bubble = host.querySelector<HTMLElement>('[data-msg-id="long-outgoing"] [data-message-bubble]')!
  const width = () => bubble.getBoundingClientRect().width
  const fitted = width(), corners = bubble.style.borderRadius
  // The message before it goes: it begins its group now, with another corner.
  await act(async () => writeRows('receipt-layout', rows => rows.filter(row => row.id !== 'short-outgoing')))
  await until('the bubble is drawn again', () => bubble.style.borderRadius !== corners)
  expect(width()).toBe(fitted)
  bubble.style.removeProperty('inline-size')
  expect(width(), 'it would have been wider').toBeGreaterThan(fitted + 8)
})

it('every bubble style has one and the same width, as a fitted one depends on it', () => {
  const flags = Array.from({ length: 32 }, (_, bits) => [1, 2, 4, 8, 16].map(bit => !!(bits & bit)) as Parameters<typeof buildBubbleStyle>)
  expect(new Set(flags.map(of => buildBubbleStyle(...of).width)).size).toBe(1)
})

async function settledReceiptAt(host: HTMLElement, width: number) {
  await page.viewport(width, 704)
  const bubble = host.querySelector<HTMLElement>('[data-msg-id="long-outgoing"] [data-message-bubble]')!
  const body = bubble.querySelector('.gg-md')!
  await until('the phone frame responds to the actual viewport resize', () => host.querySelector('[data-phone-shell]')!.getBoundingClientRect().width === width)
  for (let frame = 0; frame < 5; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const fitted = bubble.style.getPropertyValue('inline-size')
  const lines = renderedTextLines(body)
  bubble.style.removeProperty('inline-size')
  const originalLines = renderedTextLines(body)
  bubble.style.setProperty('inline-size', fitted)
  const padding = getComputedStyle(bubble)
  const shell = host.querySelector('[data-phone-shell]')!.getBoundingClientRect()
  const mark = host.querySelector('[data-msg-id="long-outgoing"] [data-testid="message-read-receipt"]')!.getBoundingClientRect()
  expect(lines).toEqual(originalLines)
  expect(padding.paddingLeft).toBe('10px')
  expect(padding.paddingRight).toBe(padding.paddingLeft)
  expect(mark.left).toBeGreaterThanOrEqual(shell.left)
  expect(mark.right).toBeLessThanOrEqual(shell.right)
  const ink = host.querySelector('[data-msg-id="long-outgoing"] [data-testid="message-read-receipt"] svg')!.getBoundingClientRect()
  expect(ink.right).toBeLessThan(bubble.getBoundingClientRect().left)
  return { lines, fitted, bubbleWidth: bubble.getBoundingClientRect().width, markLeft: mark.left, markRight: mark.right }
}

it.each(['light', 'dark'] as const)('%s: a 347→390→347 resize preserves the original line ends without feeding the fitted width back into itself', async theme => {
  const host = await mount(theme, 347, '请帮我确认一下设备当前登录的是哪个账号')
  const first = await settledReceiptAt(host, 347)
  const wide = await settledReceiptAt(host, 390)
  const restored = await settledReceiptAt(host, 347)
  expect(wide.lines).not.toEqual(first.lines)
  expect(restored).toEqual(first)
})

it('keeps the original desktop receipt size and disk without the phone-chat presentation', async () => {
  harness = createReactHarness()
  await harness.render(<ReadReceiptRing read={1} total={1} />)
  const svg = harness.container.querySelector('svg')!
  expect(svg.getAttribute('width')).toBe('15')
  expect(svg.getAttribute('viewBox')).toBe('0 0 15 15')
  expect(svg.querySelector('[fill="var(--live)"]')!.getAttribute('r')).toBe('5.9')
  expect(svg.querySelector('circle[stroke="var(--faint-fg)"]')).not.toBeNull()
})

it.each([{ read: 0, progressArcs: 0 }, { read: 1, progressArcs: 1 }])('keeps the actual unread track and $progressArcs progress arcs at $read/2', async ({ read, progressArcs }) => {
  harness = createReactHarness()
  await harness.render(<ReadReceiptRing read={read} total={2} phoneChat />)
  const svg = harness.container.querySelector('svg')!
  expect(svg.querySelector('circle[stroke="var(--faint-fg)"]')).not.toBeNull()
  expect(svg.querySelectorAll('circle[stroke="var(--live)"]')).toHaveLength(progressArcs)
  expect(svg.querySelector('path')).toBeNull()
})

it.each([347, 390])('%s px: phone paragraphs and lists keep the chat rhythm: 12px between, 28px indent, 4px between items', async width => {
  const host = await mount('light', width, '先核对外观。\n\n再检查这两项：\n\n- 颜色一致\n- 尺寸一致')
  const body = host.querySelector('[data-msg-id="long-outgoing"] .gg-md')!
  const paragraphs = body.querySelectorAll(':scope > p')
  const list = body.querySelector('ul')!
  const items = list.querySelectorAll('li')
  expect(paragraphs).toHaveLength(2)
  expect(paragraphs[1].getBoundingClientRect().top - paragraphs[0].getBoundingClientRect().bottom).toBe(12)
  expect(list.getBoundingClientRect().top - paragraphs[1].getBoundingClientRect().bottom).toBe(12)
  expect(getComputedStyle(list).paddingLeft).toBe('28px')
  expect(items[1].getBoundingClientRect().top - items[0].getBoundingClientRect().bottom).toBe(4)
})

it.each([347, 390])('%i px: a transcript shorter than the phone viewport also rests above the signed dock', async width => {
  const host = await mount('light', width, '短消息。')
  const bubble = host.querySelector('[data-msg-id="long-outgoing"] [data-message-bubble]')!
  const dock = host.querySelector('[data-chat-bottom-dock]')!
  const list = host.querySelector<HTMLElement>('[data-phone-chat-list]')!
  expect(list.scrollTop).toBe(0)
  expect(list.scrollHeight - list.clientHeight).toBe(0)
  expect(dock.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom).toBe(8)
})

it.each([347, 390])('keeps the last long message 8px above the phone dock at %i px', async width => {
  const host = await mount('light', width, words.repeat(20))
  const bubble = host.querySelector('[data-msg-id="long-outgoing"] [data-message-bubble]')!
  const dock = host.querySelector('[data-chat-bottom-dock]')!
  const list = host.querySelector<HTMLElement>('[data-phone-chat-list]')!
  await until('the overflowing transcript settles at its scroll end', () => list.scrollHeight > list.clientHeight && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) < 1)
  expect(dock.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom).toBe(8)
})


it('uses the signed phone chat font fallback order without changing the surrounding phone shell', async () => {
  const host = await mount('light', 390)
  const shell = host.querySelector('[data-phone-shell]')!
  const surface = host.querySelector('[data-chat-surface]')!
  const time = surface.querySelector('.msg-time')!
  const signed = '-apple-system, "PingFang SC", "Noto Sans CJK SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif'
  expect(getComputedStyle(surface).fontFamily).toBe(signed)
  expect(getComputedStyle(time).fontFamily).toBe(signed)
  expect(getComputedStyle(shell).fontFamily).not.toBe(signed)
  const canvas = document.createElement('canvas').getContext('2d')!
  canvas.font = '12px ' + signed
  const referenceWidth = canvas.measureText('02:59').width
  canvas.font = '12px ' + getComputedStyle(time).fontFamily
  expect(canvas.measureText('02:59').width).toBe(referenceWidth)
})

function phoneAvatar(host: HTMLElement, id: string) {
  const row = host.querySelector(`[data-msg-id="${id}"]`)!
  const button = row.querySelector<HTMLElement>('[data-testid="message-avatar-profile-button"]')!
  return { button, target: button.getBoundingClientRect(), portrait: button.firstElementChild!.getBoundingClientRect(),
    bubble: row.querySelector('[data-message-bubble-row]')!.getBoundingClientRect() }
}

function expectPhoneAvatarTarget(host: HTMLElement, id: string) {
  const { button, target, portrait } = phoneAvatar(host, id)
  const list = host.querySelector('[data-phone-chat-list]')!.getBoundingClientRect()
  const dock = host.querySelector('[data-chat-bottom-dock]')!.getBoundingClientRect()
  expect([target.width, target.height]).toEqual([44, 44])
  expect([portrait.width, portrait.height]).toEqual([32, 32])
  expect(portrait.left).toBeGreaterThanOrEqual(target.left)
  expect(portrait.top).toBeGreaterThanOrEqual(target.top)
  expect(portrait.right).toBeLessThanOrEqual(target.right)
  expect(portrait.bottom).toBeLessThanOrEqual(target.bottom)
  expect(target.left).toBeGreaterThanOrEqual(list.left)
  expect(target.top).toBeGreaterThanOrEqual(list.top)
  expect(target.right).toBeLessThanOrEqual(list.right)
  expect(target.bottom).toBeLessThanOrEqual(list.bottom)
  // A pinned avatar stands on the input card: the card's edge covers its last 2px and nothing more.
  const edge = host.querySelector('[data-chat-bottom-dock] [data-slot="composer-bar"]')!.getBoundingClientRect().top
  expect(edge).toBeGreaterThanOrEqual(dock.top)
  expect(target.bottom).toBeLessThanOrEqual(edge + 2)
  for (const [x, y] of [[target.left + 1, target.top + 22], [target.right - 1, target.top + 22],
    [target.left + 22, target.top + 1], [target.left + 22, Math.min(target.bottom, edge) - 1], [portrait.x + 16, Math.min(portrait.bottom, edge) - 1]]) {
    expect(button.contains(document.elementFromPoint(x, y)), 'the entire portrait and four rounded-target edge midpoints still reach the existing avatar button').toBe(true)
  }
}

it.each(['light', 'dark'].flatMap(theme => [347, 390].map(width => ({ theme, width }))))(
  '$theme $width: both phone portraits align with their bubble bottom inside the existing 44px profile target', async ({ theme, width }) => {
    const host = await mount(theme as 'light' | 'dark', width)
    for (const id of ['incoming', 'long-outgoing']) {
      await until('the row avatar portal is attached', () => !!host.querySelector(`[data-msg-id="${id}"] [data-testid="message-avatar-profile-button"]`))
      const { portrait, bubble } = phoneAvatar(host, id)
      const gap = id === 'incoming' ? bubble.left - portrait.right : portrait.left - bubble.right
      expect(gap, 'the painted avatar and bubble have the signed 6px horizontal gap').toBe(6)
      expect(portrait.bottom).toBe(bubble.bottom)
      expectPhoneAvatarTarget(host, id)
    }
  },
)

it.each([347, 390])('%i px: a long group avatar stays inside the scroll viewport and on the input card edge as the group tail enters', async width => {
  const host = await mount('light', width, words.repeat(20))
  const list = host.querySelector<HTMLElement>('[data-phone-chat-list]')!
  const row = host.querySelector('[data-msg-id="long-outgoing"]')!
  const track = row.querySelector<HTMLElement>('[data-avatar-track]')!
  await until('the overflowing group reaches its tail', () => Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) < 1)
  await until('the long group avatar portal is attached', () => !!row.querySelector('[data-testid="message-avatar-profile-button"]'))
  const initialTrack = track.style.height
  expectPhoneAvatarTarget(host, 'long-outgoing')
  expect(phoneAvatar(host, 'long-outgoing').portrait.bottom).toBe(phoneAvatar(host, 'long-outgoing').bubble.bottom)
  list.scrollTop -= 150
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expectPhoneAvatarTarget(host, 'long-outgoing')
  expect(phoneAvatar(host, 'long-outgoing').bubble.bottom).toBeGreaterThan(list.getBoundingClientRect().bottom)
  expect(phoneAvatar(host, 'long-outgoing').target.bottom)
    .toBe(host.querySelector('[data-chat-bottom-dock] [data-slot="composer-bar"]')!.getBoundingClientRect().top + 2)
  expect(track.style.height).toBe(initialTrack)
  list.scrollTop = list.scrollHeight
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expectPhoneAvatarTarget(host, 'long-outgoing')
  expect(phoneAvatar(host, 'long-outgoing').portrait.bottom).toBe(phoneAvatar(host, 'long-outgoing').bubble.bottom)
})

it.each([347, 390])('%i px: tapping the bottom of the aligned phone portrait still opens the existing profile and Escape closes it', async width => {
  const host = await mount('light', width)
  const { button, portrait } = phoneAvatar(host, 'incoming')
  const hit = document.elementFromPoint(portrait.x + 16, portrait.bottom - 1)!
  expect(button.contains(hit)).toBe(true)
  await userEvent.click(hit)
  await until('the real profile trigger opens its existing card', () => button.hasAttribute('data-popup-open'))
  await userEvent.keyboard('{Escape}')
  await until('Escape closes the profile without changing the transcript', () => !button.hasAttribute('data-popup-open'))
  expectPhoneAvatarTarget(host, 'incoming')
})


it.each([
  { locale: 'en-US', scale: 1.25, key: 'en', names: ['Codex 1', 'Alexander Morgan'] },
  { locale: 'zh-CN', scale: 1, key: 'zh', names: ['陈默', '欧阳小满'] },
] as const)('$locale: phone sender names keep their full text and the last-glyph room', async ({ locale, scale, key, names }) => {
  const root = document.documentElement.style
  const scaleBefore = root.getPropertyValue('--text-scale')
  const fontBefore = window.__guguFontScale
  try {
    root.setProperty('--text-scale', String(scale))
    window.__guguFontScale = scale
    const host = await mount('light', 375, locale === 'en-US' ? 'See you tomorrow.' : '明天见。', { locale, names })
    const labels = names.map((name, i) => {
      const inner = host.querySelector<HTMLElement>(`[data-msg-id="extra-${i}"] .msg-sender-link > .msg-sender-name`)!
      expect(inner?.textContent).toBe(name)
      return inner
    })
    const phase = import.meta.env.VITE_Q698_CAPTURE
    if (phase) {
      await page.screenshot({ path: `__screenshots__/q698/names-${key}-${phase}.png`, animations: 'disabled', caret: 'hide' })
    }
    for (const inner of labels) expectFullSenderName(inner)
  } finally {
    root.setProperty('--text-scale', scaleBefore)
    window.__guguFontScale = fontBefore
  }
})

function expectFullSenderName(inner: HTMLElement) {
  expect(inner.clientWidth).toBeGreaterThan(0)
  expect(inner.scrollWidth, inner.textContent ?? '').toBeLessThanOrEqual(inner.clientWidth)
  const outer = inner.parentElement!
  expect(getComputedStyle(outer).paddingInlineEnd).toBe('1px')
  expect(getComputedStyle(inner).paddingInlineEnd).toBe('0px')
  const text = document.createRange()
  text.selectNodeContents(inner)
  expect(outer.getBoundingClientRect().right - text.getBoundingClientRect().right).toBeGreaterThanOrEqual(0.5)
}
