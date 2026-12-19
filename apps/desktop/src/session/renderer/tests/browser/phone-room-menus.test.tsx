import { act, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { Popover } from '@/components/ui/Popover'
import { pressBack } from '@/components/ui/sheetStack'
import { MemberProfileRoot, MemberProfilePopover } from '@/components/MemberProfilePopover'
import type { ActiveMemberProfile } from '@/components/memberProfileModels'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { PhoneRoomComposerControls } from '@/mobile/chat/PhoneRoomComposerControls'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// The phone room's Topics and Agents open the shared menu with the desktop's topic rows: a long press on a topic pins it,
// a topic you can see but have not joined is still listed. The menu is the composer's bottom drawer: on the keyboard while
// it is up, and the same box through a whole search.
const topic = (id: string, name: string, joined = true): TopicSummary => ({ chat_id: id, name, source_message_id: `anchor-${id}`, creator_user_id: 'owner', last_message_at: null, message_count: 3, participant_count: 2, is_participant: joined })
const topics = [topic('joined', '设计讨论'), topic('seen-only', '只看得见的话题', false)]
const agent = (n: number): MemberProfileCardModel => ({ id: `agent-${n}`, displayName: n === 0 ? '设计助手' : `智能体 ${n}`, avatar: null, email: null, type: 'agent', ownerUserId: 'another-owner', role: 'member', membership: 'current', profileScope: 'group', agentStatus: 'offline' })
const agents = Array.from({ length: 14 }, (_, n) => agent(n))
const pinChat = vi.fn(async () => {})
const onPick = vi.fn()
let harness: ReturnType<typeof createReactHarness> | null = null
let setKeyboard: (visible: boolean) => void = () => {}
/** The App's keyboard (336px of the 844px page) as the shell reads it: it never shrinks the WebView (@@@phone-keyboard-inset). */
const KEYBOARD = 336
afterEach(() => { harness?.cleanup(); harness = null; document.documentElement.removeAttribute('data-phone-shell'); document.documentElement.removeAttribute('data-phone-root'); pinChat.mockClear(); onPick.mockClear() })

function Content() {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  const [keyboardVisible, set] = useState<boolean | null>(null)
  setKeyboard = set
  return <PhoneViewportContext.Provider value={{ viewportHeight: keyboardVisible ? 844 - KEYBOARD : null, viewportOffsetTop: 0, inputFocused: !!keyboardVisible, keyboardVisible }}>
    <PhoneRoomComposerControls chatId="room" topics={topics} topicsReady current={null} onPick={onPick} members={agents}
      roster={{ ready: true, failed: false, retry: vi.fn() }} userId="owner" profileOpener={{ handle }} onOpenAgent={vi.fn()} />
    <ChatComposer mobile editorOptions={{ inputTestId: 'room-editor' }} onSubmit={vi.fn()} />
    <MemberProfileRoot handle={handle}>{profile => <MemberProfilePopover profile={profile} onClose={() => handle.close()} />}</MemberProfileRoot>
  </PhoneViewportContext.Provider>
}

async function mount() {
  await page.viewport(390, 844)
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.setAttribute('data-phone-root', '')
  setLocalePreference('zh-CN')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: '8px' })
  await renderWithAppProviders(harness, <LocalizationProvider><SessionUiTheme theme="light"><MessageProvider locale="zh-CN" translate={translateSessionMessage}><Content /></MessageProvider></SessionUiTheme></LocalizationProvider>, {
    auth: { id: 'owner' },
    // Only the joined topic is in the chat list; the other one comes from the room's topic list alone.
    chat: { chats: [chat({ id: 'room', kind: 'group' }), chat({ id: 'joined', kind: 'topic', name: '设计讨论', source_chat_id: 'room' })], pinChat },
  })
  await until('the composer', () => !!harness?.container.querySelector('[contenteditable]'))
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-topic-id="${id}"]`)

it('a long press on a topic row opens its menu, and Pin there pins the topic', async () => {
  await mount()
  await page.viewport(348, 694)
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  await page.getByTestId('phone-room-topics').click()
  await until('the topic row', () => !!row('joined'))
  const element = row('joined')!
  const box = element.getBoundingClientRect()
  const at = { bubbles: true, pointerType: 'touch', clientX: box.left + 40, clientY: box.top + box.height / 2 }
  element.dispatchEvent(new PointerEvent('pointerdown', at))
  await until('the row menu opens after the press is held', () => !!document.querySelector('[data-testid="conversation-row-pin"]'))
  element.dispatchEvent(new PointerEvent('pointerup', at))
  expect(onPick).not.toHaveBeenCalled()
  const pin = document.querySelector('[data-testid="conversation-row-pin"]')!
  const stage = import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE
  if (stage) {
    await waitForEntranceSettled(pin.closest('[role="menu"]') ?? pin)
    await page.screenshot({ path: `__screenshots__/phone-chat-actions/${stage}/C-F29-348x694.png` })
  }
  await userEvent.click(pin)
  expect(pinChat).toHaveBeenCalledExactlyOnceWith('joined', true)
  // No pin button on the row itself.
  expect(document.querySelector('[data-testid="phone-room-controls-sheet"] button[aria-label*="置顶"]')).toBeNull()
})

it('lists a topic you can see but have not joined, and opens it', async () => {
  await mount()
  await page.getByTestId('phone-room-topics').click()
  await until('both topics are listed', () => !!row('joined') && !!row('seen-only'))
  expect(row('seen-only')!.textContent).toContain('只看得见的话题')
  await userEvent.click(row('seen-only')!)
  expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chat_id: 'seen-only' }))
})

it('opening a long menu leaves its search field alone until it is tapped, and the arrow keys walk the rows', async () => {
  await mount()
  const editor = harness!.container.querySelector<HTMLElement>('[contenteditable]')!
  editor.focus()
  const focused: Element[] = []
  document.addEventListener('focusin', event => focused.push(event.target as Element))
  await page.getByTestId('phone-room-agents').click()
  const sheet = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')!
  await until('the menu has the focus', () => !!sheet()?.contains(document.activeElement))
  await new Promise(resolve => setTimeout(resolve, 300))
  const field = sheet().querySelector('input')!
  expect(focused).not.toContain(field)
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(sheet().querySelector('[data-testid="phone-room-agent"]'))
  await userEvent.click(field)
  expect(document.activeElement).toBe(field)
  await userEvent.keyboard('智能体 13')
  await until('one agent is left', () => sheet().querySelectorAll('[data-testid="phone-room-agent"]').length === 1)
})

const drawer = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')
const edges = () => { const box = drawer()!.getBoundingClientRect(); return [box.left, box.top, box.right, box.bottom] }

it.each(['topics', 'agents'] as const)('the %s drawer opens with the keyboard down, then stands on it and keeps its box through a whole search', async which => {
  await mount()
  const editor = harness!.container.querySelector<HTMLElement>('[contenteditable]')!
  editor.focus()
  // A chat's key row is away while the keyboard is up (hideWithKeyboard): the drawer opens from it with the keyboard down.
  await page.getByTestId(`phone-room-${which}`).click()
  await until('the drawer', () => !!drawer())
  await waitForEntranceSettled(drawer()!)
  // 12px from the sides, its bottom 8px over the bottom of the page, half the page high.
  expect(edges()).toEqual([12, 844 - 8 - 422, 390 - 12, 844 - 8])
  const field = drawer()!.querySelector<HTMLInputElement>('.gg-menu-search input')
  // Opening it does not raise the keyboard: the search field has the focus only once it is tapped.
  expect(document.activeElement).not.toBe(field)
  if (which === 'topics') {
    // No search here; a keyboard that comes up all the same finds the drawer standing on it.
    expect(field).toBeNull()
    await act(() => setKeyboard(true))
    await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame)
    expect(edges()).toEqual([12, 844 - KEYBOARD - 8 - 422, 390 - 12, 844 - KEYBOARD - 8])
    return
  }
  const steps: Record<string, number[]> = {}
  const step = async (name: string) => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); steps[name] = edges() }
  // Tapping the search raises the keyboard: the drawer stands on it and keeps that box through the whole search, under
  // the keyboard nothing. (The key row steps aside only for the draft's keyboard.)
  await userEvent.click(field!)
  await act(() => setKeyboard(true))
  await step('search')
  const open = steps.search!
  expect(open).toEqual([12, 844 - KEYBOARD - 8 - 422, 390 - 12, 844 - KEYBOARD - 8])
  const word = '智能体 13'
  await userEvent.keyboard(word)
  await until('one agent is left', () => drawer()!.querySelectorAll('[data-testid="phone-room-agent"]').length === 1)
  await step('typed')
  for (let left = word.length - 1; left >= 0; left--) {
    await userEvent.keyboard('{Backspace}')
    await until(`${left} characters left`, () => field!.value.length === left)
    await step(`deleted to ${left}`)
  }
  expect(drawer()!.querySelectorAll('[data-testid="phone-room-agent"]')).toHaveLength(14)
  // The search row lines up with the rows: the magnifier on their icons' left edge, the text on their names'.
  const row = drawer()!.querySelector<HTMLElement>('[data-testid="phone-room-agent"]')!
  const glyph = field!.closest('.gg-menu-search')!.querySelector('svg')!.getBoundingClientRect()
  const column = row.querySelector('.gg-menu-item-icon')!
  expect(glyph.left).toBe(column.getBoundingClientRect().left)
  expect(field!.getBoundingClientRect().left).toBe(column.nextElementSibling!.getBoundingClientRect().left)
  await userEvent.keyboard('没有这个人')
  await expect.element(page.getByText('无结果', { exact: true })).toBeVisible()
  await step('no results')
  expect(Object.keys(steps)).toHaveLength(2 + word.length + 1)
  for (const [name, box] of Object.entries(steps)) expect(box, name).toEqual(open)
  const glass = field!.closest('.gg-menu-search')!.querySelector('svg')!.getBoundingClientRect()
  expect([glass.width, glass.height]).toEqual([16, 16])
  // Only the rows scroll: the field stays at the top of the list.
  const list = drawer()!.querySelector<HTMLElement>('.gg-phone-room-menu-list')!
  expect(list.firstElementChild).toBe(field!.closest('.gg-menu-search'))
})

it.each(['swipe', 'outside', 'back'] as const)('the drawer closes on a %s and the draft stays', async how => {
  await mount()
  const editor = harness!.container.querySelector<HTMLElement>('[contenteditable]')!
  await userEvent.click(editor)
  await userEvent.keyboard('还没发的草稿')
  await page.getByTestId('phone-room-agents').click()
  await until('the drawer', () => !!drawer())
  await waitForEntranceSettled(drawer()!)
  if (how === 'swipe') {
    const head = page.getByTestId('phone-room-controls-sheet-head')
    const box = head.element().getBoundingClientRect()
    const x = box.left + 40, y = box.top + box.height / 2
    head.element().dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, clientX: x, clientY: y, bubbles: true }))
    for (const dy of [20, 50, 90]) head.element().dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: x, clientY: y + dy, bubbles: true }))
    expect(getComputedStyle(drawer()!).translate).toBe('0px 90px')
    head.element().dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, clientX: x, clientY: y + 90, bubbles: true }))
  }
  else if (how === 'outside') await userEvent.click(document.querySelector<HTMLElement>('.gg-phone-room-shade')!, { position: { x: 195, y: 40 } })
  else await act(() => pressBack())
  await until('the drawer is closed', () => !drawer())
  expect(harness!.container.querySelector('[data-testid="phone-room-agents"]')!.getAttribute('aria-expanded')).toBe('false')
  expect(editor.textContent).toBe('还没发的草稿')
})

it('a short swipe on the drawer head lets it settle back open', async () => {
  await mount()
  await page.getByTestId('phone-room-agents').click()
  await until('the drawer', () => !!drawer())
  await waitForEntranceSettled(drawer()!)
  const head = page.getByTestId('phone-room-controls-sheet-head').element()
  const box = head.getBoundingClientRect(), x = box.left + 40, y = box.top + box.height / 2
  head.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 8, clientX: x, clientY: y, bubbles: true }))
  head.dispatchEvent(new PointerEvent('pointermove', { pointerId: 8, clientX: x, clientY: y + 30, bubbles: true }))
  head.dispatchEvent(new PointerEvent('pointerup', { pointerId: 8, clientX: x, clientY: y + 30, bubbles: true }))
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(drawer()).not.toBeNull()
  expect(drawer()!.style.translate).toBe('')
})
