import { createRef, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { commands, page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import { until, untilStable, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))

declare module 'vitest/browser' {
  interface BrowserCommands {
    androidComposerTap(x: number, y: number): Promise<void>
    androidComposerGesture(kind: 'hold' | 'scroll', x: number, y: number): Promise<void>
  }
}

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup()
  harness = undefined
  writeThemePreference('system')
})

const capture = import.meta.env.VITE_MOBILE_DISMISS_EVIDENCE as string | undefined
const panelEvidence = import.meta.env.VITE_PHONE_COMPOSER_PANEL_EVIDENCE === '1'
const group = chat({ id: 'synthetic-panel-group', kind: 'group', name: '合成测试群', avatar: null })
const person = displayIdentity('panel-group-member', { type: 'human', display_name: '测试成员' })
const sample = message({
  id: 'synthetic-bubble', chat_id: group.id, seq: 1, sender_user_id: person.id, content: '这是一条合成的群聊消息，用来测试点击消息区。',
})

function phoneShell(children: ReactNode) {
  return <ThemeProvider><LocalizationProvider>
    <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
      style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--ta-panel-bg)', paddingTop: 'env(safe-area-inset-top)' }}>
      <PhoneChatPage ref={createRef<PhoneChatPageHandle>()} mobile shown enabled desktopShown={false} place={group.id} onBack={() => {}}>
        <div className="flex min-h-0 min-w-0 flex-[1_1_auto]">{children}</div>
      </PhoneChatPage>
    </PhoneViewportShell>
    <KeyboardDispatcher />
  </LocalizationProvider></ThemeProvider>
}

async function renderGroup({ scrollable = false, withReaction = false, theme = 'dark', width = 390, signed = true }: {
  scrollable?: boolean; withReaction?: boolean; theme?: 'dark' | 'light'; width?: number; signed?: boolean
} = {}) {
  // The default browser runner's 720px host clips taller iframes. Keep the
  // normal regression fully visible; the Android evidence runner has room at 844px.
  await page.viewport(width, capture || import.meta.env.VITE_PHONE_DOCK_OCCLUSION ? 844 : 665)
  setLocalePreference('zh-CN')
  writeThemePreference(theme)
  harness = createReactHarness()
  const root = harness.container
  root.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  const state = chatWindowStub()
  const reaction = vi.fn(async () => {})
  state.write(group.id, () => scrollable
    ? [...Array.from({ length: 24 }, (_, i) => message({
      chat_id: group.id, id: `synthetic-scroll-${i}`, seq: i + 1,
      sender_user_id: person.id, content: `供滚动测试的合成消息 ${i + 1}`,
    })), { ...sample, seq: 25 }]
    : [withReaction ? { ...sample, reactions: [{ emoji: '👍', count: 1, my_reaction: false }] } : sample])
  await renderWithAppProviders(harness, phoneShell(<ChatAreaPanel imPage={signed} chatId={group.id} mobile navigationTarget />), {
    contacts: {}, auth: { id: 'user-1', avatarUrl: undefined },
    chat: { ...state, activeChat: group, activeChatId: group.id, chats: [group], identitiesById: { [person.id]: person },
      // ChatLineScope takes the actual reaction action from this conversation.
      conversations: { ...state.conversations, actions: (...args) => ({ ...state.conversations.actions(...args), toggleReaction: reaction }) },
    },
  })
  const viewport = () => root.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')
  await until('the real mobile group, its message, and the composer are painted', () =>
    !!root.querySelector('.gg-phone-viewport-shell[data-phone-shell] [data-shell-chat-detail][data-mobile]')
    && !!viewport()?.querySelector('[data-msg-id="synthetic-bubble"]')
    && !!root.querySelector('[data-chat-composer] [contenteditable]'))
  await document.fonts.ready
  expect(document.documentElement.dataset.theme).toBe(theme)
  if (capture) {
    expect(navigator.userAgent).toContain('Android')
    expect(navigator.maxTouchPoints).toBeGreaterThan(0)
    expect(root.getBoundingClientRect().width).toBe(width)
  }
  return { root, viewport: viewport()!, reaction }
}

const attachments = () => page.getByTestId('chat-composer-attach-panel')

async function tap(element: Element, x: number, y: number) {
  if (!capture) {
    await page.elementLocator(element).click({ position: { x, y } })
    return
  }
  await commands.androidComposerTap(...screenCoordinates(element, x, y))
}

function screenCoordinates(element: Element, x: number, y: number): [number, number] {
  const rect = element.getBoundingClientRect()
  const frame = window.frameElement?.getBoundingClientRect()
  return [rect.left + x + (frame?.left ?? 0), rect.top + y + (frame?.top ?? 0)]
}

async function tapCenter(element: HTMLElement) {
  if (!capture) {
    await page.elementLocator(element).click()
    return
  }
  const rect = element.getBoundingClientRect()
  const x = element.clientWidth / 2, y = element.clientHeight / 2
  expect(element.contains(document.elementFromPoint(rect.left + x, rect.top + y)), 'the intended control is the real hit target').toBe(true)
  await tap(element, x, y)
}

async function openAttachments(root: HTMLElement) {
  const trigger = root.querySelector<HTMLElement>('[data-testid="chat-composer-attach-menu"]')!
  await tapCenter(trigger)
  await expect.element(attachments()).toBeVisible()
  await waitForEntranceSettled(attachments().element())
  return trigger
}

async function screenshot(root: HTMLElement, step: string) {
  if (capture) await page.screenshot({ element: root, path: `__screenshots__/mobile-dismiss-composer/${capture}-${step}.png` })
}

function directExpressions(root: HTMLElement) {
  const trigger = root.querySelector<HTMLButtonElement>('[data-chat-composer] [data-phone-expressions][data-testid="chat-composer-expressions"]')
  expect(trigger, 'the real phone composer has a dedicated expressions button').not.toBeNull()
  return trigger!
}

const expressions = () => page.getByTestId('chat-composer-expression-panel')
const sharedPanel = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
/** The tray rises over 250ms; its measured place is where that ends. */
const traySettled = (root: HTMLElement) => waitForEntranceSettled(sharedPanel(root)!)
const attachmentButton = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-testid="chat-composer-attach-menu"]')!

async function tapBlankMessageArea(viewport: HTMLElement) {
  const rect = viewport.getBoundingClientRect()
  const x = Math.round(rect.width / 2)
  const y = [.4, .25, .15, .55, .7, .1].map(part => Math.round(rect.height * part)).find(y => {
    const screenY = rect.top + y
    // The true scroll viewport ends above the dock while a phone panel is open.
    const hit = document.elementFromPoint(rect.left + x, screenY)
    return !!hit && (hit.matches('.gg-phone-composer-shade') || (viewport.contains(hit) && !hit.closest('[data-msg-id]')))
  })
  expect(y, 'a visible point is genuinely blank inside the message viewport').toBeDefined()
  await tap(document.querySelector('.gg-phone-composer-shade') ?? viewport, x, y!)
}

it('dismisses the real attachment panel when the message area blank space is tapped', async () => {
  const { root, viewport } = await renderGroup()
  const trigger = await openAttachments(root)
  await expect.element(page.getByTestId('chat-composer-attach-expressions')).not.toBeInTheDocument()
  await screenshot(root, 'panel-open')
  await tapBlankMessageArea(viewport)
  await screenshot(root, 'after-blank-tap')
  await until('blank message tap closes the real attachment panel', () => !document.querySelector('[data-testid="chat-composer-attach-panel"]'))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})


it('dismisses both phone composer panels when tapped in the blank transcript', async () => {
  const { root, viewport } = await renderGroup()
  const attach = await openAttachments(root)
  await tapBlankMessageArea(viewport)
  await expect.element(attachments()).not.toBeInTheDocument()
  expect(attach.getAttribute('aria-expanded')).toBe('false')

  const trigger = directExpressions(root)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await tapCenter(trigger)
  await expect.element(expressions()).toBeVisible()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(sharedPanel(root)?.querySelector('[data-testid="chat-composer-expression-panel"]')).not.toBeNull()
  expect(document.querySelector('.gg-sheet-backdrop[data-sheet-mobile="true"]')).toBeNull()

  // Opening animates the dock's block size in flow. Sample the blank point from the
  // final transcript rectangle, rather than replaying coordinates picked before it shrinks.
  await traySettled(root)
  const dock = root.querySelector<HTMLElement>('[data-chat-bottom-dock][data-phone-composer-flow="true"]')!
  expect(dock, 'the open picker keeps the dock in the column flow').not.toBeNull()
  expect(getComputedStyle(dock).position).toBe('relative')
  expect(viewport.getBoundingClientRect().bottom, 'the settled dock must not cover the transcript').toBeLessThanOrEqual(dock.getBoundingClientRect().top)
  await tapBlankMessageArea(viewport)
  await expect.element(expressions()).not.toBeInTheDocument()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await expect.element(attachments()).not.toBeInTheDocument()
})

it('blurs the editor on a message tap without discarding the draft', async () => {
  const { root, viewport } = await renderGroup()
  const editor = root.querySelector<HTMLElement>('[data-chat-composer] [contenteditable]')!
  await tapCenter(editor)
  await userEvent.type(editor, 'keep this draft')
  expect(document.activeElement).toBe(editor)
  const bubble = viewport.querySelector<HTMLElement>('[data-message-bubble]')!
  await tapCenter(bubble)
  await until('the message tap relinquishes editor focus', () => document.activeElement !== editor)
  expect(editor.textContent).toContain('keep this draft')
})

it('dismisses attachments on the same tap that runs a real message button', async () => {
  const { root, viewport, reaction } = await renderGroup({ withReaction: true })
  const button = viewport.querySelector<HTMLButtonElement>('[data-message-reactions] button')!
  await openAttachments(root)
  await traySettled(root)
  await tapCenter(button)
  await until('the underlying reaction runs and attachments close', () => ({
    calls: reaction.mock.calls.length, open: !!root.querySelector('[data-testid="chat-composer-attach-panel"]'),
  }), state => state.calls === 1 && !state.open)
  expect(reaction.mock.calls).toEqual([['synthetic-bubble', '👍']])
})

it('dismisses the in-flow expression picker on the same tap that runs a message button', async () => {
  const { root, viewport, reaction } = await renderGroup({ withReaction: true })
  const button = viewport.querySelector<HTMLButtonElement>('[data-message-reactions] button')!
  await tapCenter(directExpressions(root))
  await expect.element(expressions()).toBeVisible()
  expect(document.querySelector('.gg-sheet-backdrop[data-sheet-mobile="true"]')).toBeNull()
  await tapCenter(button)
  await until('one tap both runs the reaction and closes expressions', () => reaction.mock.calls.length === 1 && !sharedPanel(root))
  expect(reaction.mock.calls).toEqual([['synthetic-bubble', '👍']])
})

it.each([{ signed: true, surface: 'ordinary phone group' }, { signed: false, surface: 'embedded phone group' }])(
  '$surface: moves the composer up, shrinks the transcript, then swaps either picker in place', async ({ signed }) => {
  const { root, viewport } = await renderGroup({ signed })
  const composer = root.querySelector<HTMLElement>('[data-chat-composer] [data-slot="composer"]')!
  const composerTop = () => composer.getBoundingClientRect().top
  const transcriptHeight = () => viewport.getBoundingClientRect().height
  const avatar = () => viewport.querySelector<HTMLElement>('[data-avatar-track] [data-chat-dock-reads]')
  await until('the group message avatar is positioned', () => (avatar()?.getBoundingClientRect().height ?? 0) > 0)
  const avatarTop = () => avatar()!.getBoundingClientRect().top
  const bubbleBottom = () => viewport.querySelector('[data-msg-id="synthetic-bubble"] [data-message-bubble]')!.getBoundingClientRect().bottom
  const anchor = () => bubbleBottom() - avatarTop()
  await untilStable('the sticky avatar and its message settle above the dock', anchor)
  const closed = { top: composerTop(), height: transcriptHeight(), avatarAnchor: anchor() }

  await openAttachments(root)
  const panel = sharedPanel(root)!
  await traySettled(root)
  const trayBounds = panel.getBoundingClientRect()
  expect(attachments().element().querySelector('[role="checkbox"]')).toBeNull()
  const open = { top: composerTop(), height: transcriptHeight() }
  expect(open.top).toBeLessThan(closed.top)
  expect(open.height).toBeLessThan(closed.height)
  // The flow dock already shortened the scroll viewport; its height must not also push the sticky avatar.
  expect(anchor()).toBeCloseTo(closed.avatarAnchor, 0)
  expect(composer.getBoundingClientRect().bottom).toBeLessThanOrEqual(trayBounds.top + 1)
  expect(viewport.getBoundingClientRect().bottom).toBeLessThanOrEqual(trayBounds.top + 1)

  // Both pickers take the keyboard's place: switching swaps the tray's content where it is.
  await tapCenter(directExpressions(root))
  await expect.element(expressions()).toBeVisible()
  await expect.element(attachments()).not.toBeInTheDocument()
  expect(sharedPanel(root)).toBe(panel)
  expect(panel.getBoundingClientRect().height).toBeCloseTo(trayBounds.height, 0)
  expect(composerTop()).toBeCloseTo(open.top, 0)
  expect(transcriptHeight()).toBeCloseTo(open.height, 0)
  expect(document.querySelector('.gg-sheet-backdrop[data-sheet-mobile="true"]')).toBeNull()
  expect(anchor()).toBeCloseTo(closed.avatarAnchor, 0)

  await tapCenter(attachmentButton(root))
  await expect.element(attachments()).toBeVisible()
  await expect.element(expressions()).not.toBeInTheDocument()
  expect(sharedPanel(root)).toBe(panel)
  expect(composerTop()).toBeCloseTo(open.top, 0)
  expect(transcriptHeight()).toBeCloseTo(open.height, 0)
})

it.each([
  { width: 347, theme: 'light' }, { width: 390, theme: 'light' },
  { width: 347, theme: 'dark' }, { width: 390, theme: 'dark' },
] as const)('covers the scrolled transcript behind its continuous dock at $width/$theme', async ({ width, theme }) => {
  const { root, viewport } = await renderGroup({ width, theme, scrollable: true })
  const dock = root.querySelector<HTMLElement>('[data-phone-chat-surface] [data-chat-bottom-dock]')!
  const pageColor = document.createElement('span')
  pageColor.style.color = 'var(--bg)'
  dock.appendChild(pageColor)
  const cover = getComputedStyle(dock, '::before')
  expect(cover.backgroundImage).toBe('none')
  expect(cover.backgroundColor).toBe(getComputedStyle(pageColor).color)
  expect([cover.left, cover.right, cover.bottom]).toEqual(['0px', '0px', '0px'])
  expect(cover.pointerEvents).toBe('auto')
  const edge = getComputedStyle(dock, '::after')
  expect(edge.backgroundImage).toContain('linear-gradient')
  expect(edge.pointerEvents).toBe('none')
  expect(parseFloat(edge.height)).toBe(36)
  expect(parseFloat(cover.paddingTop)).toBe(24)
  expect(cover.backgroundClip).toBe('content-box')
  expect(parseFloat(edge.width)).toBeCloseTo(dock.getBoundingClientRect().width, 0)
  expect(parseFloat(edge.top) + parseFloat(edge.height)).toBeCloseTo(parseFloat(cover.top) + parseFloat(cover.paddingTop), 0)
  const card = dock.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect()
  expect(dock.getBoundingClientRect().top + parseFloat(cover.top)).toBeCloseTo(card.top, 0)
  pageColor.remove()
  const bottom = viewport.scrollTop
  viewport.scrollTop -= 56
  await until('the transcript is genuinely away from its bottom', () => viewport.scrollTop < bottom)
  const boundary = dock.getBoundingClientRect()
  const behindDock = [...viewport.querySelectorAll('[data-message-bubble]')].some(message => {
    const box = message.getBoundingClientRect()
    return box.bottom > boundary.top + 2 && box.top < boundary.bottom - 2
  })
  expect(behindDock).toBe(true)
  if (import.meta.env.VITE_PHONE_DOCK_OCCLUSION) {
    const image = (step: string) => page.screenshot({ path: `d2-dock-occlusion/${width}-${theme}-${step}.png`, caret: 'hide', animations: 'disabled' })
    await image('actual')
    const bare = document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '.gg-phone-chat-dock::before { display: none }' }))
    try {
      await image('transparent-control')
    } finally {
      bare.remove()
    }
  }
})

it.each(['attachments', 'expressions'] as const)('returns the %s control to the actual editor without adding buttons', async kind => {
  const { root } = await renderGroup()
  const editor = root.querySelector<HTMLElement>('[data-chat-composer] [contenteditable]')!
  const trigger = kind === 'attachments' ? attachmentButton(root) : directExpressions(root)
  await tapCenter(trigger)
  await expect.element(kind === 'attachments' ? attachments() : expressions()).toBeVisible()
  expect(trigger.getAttribute('aria-label')).toBe('显示键盘')
  expect(root.querySelectorAll('[data-phone-keyboard]')).toHaveLength(1)
  await tapCenter(trigger)
  await until('the real editor receives focus and the in-flow panel closes', () => document.activeElement === editor && !sharedPanel(root))
  expect(trigger.hasAttribute('data-phone-keyboard')).toBe(false)
})

it.each(['attachments', 'expressions'] as const)('dismisses %s with Escape through the shell keyboard dispatcher', async kind => {
  const { root } = await renderGroup()
  const trigger = kind === 'attachments' ? attachmentButton(root) : directExpressions(root)
  await tapCenter(trigger)
  await expect.element(kind === 'attachments' ? attachments() : expressions()).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await expect.element(attachments()).not.toBeInTheDocument()
  await until('Escape closes the panel without opening the real editor', () => !sharedPanel(root))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement?.matches('[contenteditable]')).toBe(false)
})

function expectEdgeToEdgePanel(root: HTMLElement, panel: HTMLElement) {
  const viewport = root.getBoundingClientRect(), bounds = panel.getBoundingClientRect()
  expect.soft(viewport.width).toBe(390)
  expect.soft(bounds.left).toBeCloseTo(viewport.left, 2)
  expect.soft(bounds.right).toBeCloseTo(viewport.right, 2)
  expect.soft(bounds.bottom).toBeCloseTo(viewport.bottom, 2)
  expect.soft(bounds.height).toBe(296)
  expect.soft(panel.firstElementChild?.getBoundingClientRect().width).toBe(390)
}

it.each([
  { theme: 'light', signed: true }, { theme: 'dark', signed: true },
  { theme: 'light', signed: false }, { theme: 'dark', signed: false },
] as const)('fits both $theme pickers and leaves keyboard controls unfilled (imPage=$signed)', async ({ theme, signed }) => {
  const { root } = await renderGroup({ theme, signed })
  for (const kind of ['attachments', 'expressions'] as const) {
    const attachment = kind === 'attachments'
    const trigger = attachment ? attachmentButton(root) : directExpressions(root)
    await tapCenter(trigger)
    await expect.element(attachment ? attachments() : expressions()).toBeVisible()
    await traySettled(root)
    expectEdgeToEdgePanel(root, sharedPanel(root)!)
    expect(trigger.hasAttribute('data-phone-keyboard')).toBe(true)
    expect([trigger.offsetWidth, trigger.offsetHeight]).toEqual([36, 32])
    const hit = trigger.getBoundingClientRect()
    for (const y of [hit.top - 5, hit.top + hit.height / 2, hit.bottom + 5]) {
      expect(trigger.contains(document.elementFromPoint(hit.left + hit.width / 2, y)), 'keyboard hit span').toBe(true)
    }
    await page.elementLocator(trigger).hover()
    await until('the toolbar hover transition is settled', () => trigger.getAnimations().every(animation => animation.playState !== 'running'))
    expect.soft(getComputedStyle(trigger).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect.soft(getComputedStyle(trigger).backgroundImage).toBe('none')
  }
})

it.runIf(panelEvidence).each(['light', 'dark'] as const)('captures real %s phone composer layouts', async theme => {
  const { root } = await renderGroup({ theme })
  const snap = async (state: string, keyboard?: HTMLElement) => {
    await commands.parkPointer()
    await page.screenshot({ element: root, path: `__screenshots__/mobile-composer-panel/${theme}-${state}.png` })
    if (keyboard) await page.screenshot({ element: keyboard, path: `__screenshots__/mobile-composer-panel/${theme}-keyboard-${state}.png` })
  }
  await snap('closed')
  const attachment = await openAttachments(root)
  await snap('attachments', attachment)
  await page.getByTestId('chat-composer-attach-menu').click()
  const emoji = directExpressions(root)
  await tapCenter(emoji)
  await expect.element(expressions()).toBeVisible()
  await snap('expressions', emoji)
})

it.runIf(!!capture)('does not dismiss during a real Android scroll or long press', async () => {
  const { root, viewport } = await renderGroup({ scrollable: true })
  await tapCenter(directExpressions(root))
  await expect.element(expressions()).toBeVisible()
  const before = viewport.scrollTop
  await commands.androidComposerGesture('scroll', ...screenCoordinates(viewport, Math.round(viewport.clientWidth / 2), 80))
  await until('the real Android drag scrolled the message viewport', () => viewport.scrollTop < before)
  await expect.element(expressions()).toBeVisible()
  const visible = [...viewport.querySelectorAll<HTMLElement>('[data-message-bubble]')].find(bubble => {
    const bounds = bubble.getBoundingClientRect()
    const view = viewport.getBoundingClientRect()
    return bounds.top > view.top + 10 && bounds.bottom < view.bottom - 10
  })!
  expect(visible).toBeDefined()
  await commands.androidComposerGesture('hold', ...screenCoordinates(visible, 20, visible.clientHeight / 2))
  await until('the original message context menu still opens', () => !!document.querySelector('[data-testid="message-action-menu"]'))
  expect(root.querySelector('[data-testid="chat-composer-expression-panel"]')).not.toBeNull()
})
