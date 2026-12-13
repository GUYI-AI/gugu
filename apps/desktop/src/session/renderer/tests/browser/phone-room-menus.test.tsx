import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { Popover } from '@/components/ui/Popover'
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
// a topic you can see but have not joined is still listed, and the menu stays above the keyboard while you search.
const topic = (id: string, name: string, joined = true): TopicSummary => ({ chat_id: id, name, source_message_id: `anchor-${id}`, creator_user_id: 'owner', last_message_at: null, message_count: 3, participant_count: 2, is_participant: joined })
const topics = [topic('joined', '设计讨论'), topic('seen-only', '只看得见的话题', false)]
const agent = (n: number): MemberProfileCardModel => ({ id: `agent-${n}`, displayName: n === 0 ? '设计助手' : `智能体 ${n}`, avatar: null, email: null, type: 'agent', ownerUserId: 'another-owner', role: 'member', membership: 'current', profileScope: 'group', agentStatus: 'offline' })
const agents = Array.from({ length: 14 }, (_, n) => agent(n))
const pinChat = vi.fn(async () => {})
const onPick = vi.fn()
let harness: ReturnType<typeof createReactHarness> | null = null
let setKeyboard: (visible: boolean) => void = () => {}
afterEach(() => { harness?.cleanup(); harness = null; document.documentElement.removeAttribute('data-phone-shell'); document.documentElement.removeAttribute('data-phone-root'); pinChat.mockClear(); onPick.mockClear() })

function Content() {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  const [keyboardVisible, set] = useState<boolean | null>(null)
  setKeyboard = set
  return <PhoneViewportContext.Provider value={{ viewportHeight: null, viewportOffsetTop: 0, inputFocused: !!keyboardVisible, keyboardVisible }}>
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

it('keeps the agents menu on screen above the composer while the keyboard is up for its search', async () => {
  await mount()
  await page.getByTestId('phone-room-agents').click()
  await until('the menu with its search', () => !!document.querySelector('[data-testid="phone-room-controls-sheet"] input'))
  const field = document.querySelector<HTMLInputElement>('[data-testid="phone-room-controls-sheet"] input')!
  field.focus()
  // The keyboard takes the lower 336px; the button row stays, as in the group, and the menu grows above its button.
  await page.viewport(390, 844 - 336)
  setKeyboard(true)
  await userEvent.type(field, '设计')
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(harness!.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!.hidden).toBe(false)
  const menu = document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')!.getBoundingClientRect()
  const button = harness!.container.querySelector('[data-testid="phone-room-agents"]')!.getBoundingClientRect()
  expect(menu.height).toBeGreaterThan(80)
  expect(menu.top).toBeGreaterThanOrEqual(0)
  expect(menu.bottom).toBeLessThanOrEqual(button.top)
  expect(menu.left).toBeGreaterThanOrEqual(8)
  expect(document.querySelectorAll('[data-testid="phone-room-agent"]')).toHaveLength(1)
  expect(field.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
})
