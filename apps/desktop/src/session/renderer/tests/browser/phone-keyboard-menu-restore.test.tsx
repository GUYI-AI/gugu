import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { PhoneComposerControl, PhoneComposerControlRow, PhoneComposerSheet } from '@/mobile/composer/PhoneComposerControls'
import { LocalizationProvider } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

vi.mock('@/mobile/phone-device/recentPhotos', () => ({
  recentPhotosAvailable: () => true, askForRecentPhotosOnce: async () => {}, readRecentPhotoThumbnail: async () => null,
  readRecentPhotos: async () => [{ id: '1', version: '1', name: 'photo-1.png', mime_type: 'image/png' }], readRecentPhotoFile: vi.fn(),
}))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-phone-shell') })
const keyboard = (visible: boolean) => window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible }))

it.each([false, true])('native keyboard dismissal keeps controls available (draft=%s)', async hasText => {
  const group = true
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
    <div style={{ flex: 1, minHeight: 0 }}>Messages remain above the input</div>
    <ChatBottomDock reserve={false}><div data-chat-composer="">
      {/* A group's room row, which steps aside while the keyboard is up (PhoneRoomComposerControls). */}
      {group && <PhoneComposerControlRow hideWithKeyboard><PhoneComposerControl label="话题" testId="keyboard-fixture-topics" onClick={() => {}} /></PhoneComposerControlRow>}
      <ChatMessageComposer chatId="keyboard-test" isGroupChat={group} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
    </div></ChatBottomDock>
  </PhoneViewportShell></LocalizationProvider>)
  await until('native fixture composer', () => !!harness!.container.querySelector('[contenteditable]'))
  const input = harness.container.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const editor = input.querySelector<HTMLElement>('[contenteditable]')!
  const row = harness.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const initialTop = input.getBoundingClientRect().top
  const blur = vi.fn(), ended = vi.fn()
  editor.addEventListener('blur', blur); editor.addEventListener('compositionend', ended)
  editor.focus()
  if (hasText) {
    const engine = (editor as HTMLElement & { editor: { commands: { setContent: (text: string) => void } } }).editor
    engine.commands.setContent('<p>仍有文字草稿</p>')
    await until('real draft committed', () => editor.textContent === '仍有文字草稿')
  }
  keyboard(true)
  await page.viewport(390, 500)
  await until('the shell is 500px tall', () => harness!.container.querySelector<HTMLElement>('.gg-phone-viewport-shell')!.offsetHeight === 500)
  await until('the room row steps aside for the keyboard', () => row.hidden === true)
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' }))
  keyboard(false)
  await page.viewport(390, 844)
  await until('the shell is 844px tall', () => harness!.container.querySelector<HTMLElement>('.gg-phone-viewport-shell')!.offsetHeight === 844)
  expect(row.hidden).toBe(false)
  expect(row.getBoundingClientRect().height).toBe(32)
  expect(row.querySelectorAll('button')).toHaveLength(1)
  expect(document.activeElement).toBe(editor)
  expect(input.querySelector('[contenteditable]')).toBe(editor)
  expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  expect(input.getBoundingClientRect().top).toBe(initialTop)
  // Tapping an already-focused Android editor opens the IME without another focusin.
  keyboard(true)
  await until('the room row steps aside for the keyboard', () => row.hidden === true)
  keyboard(false)
  await until('the room row is back', () => !row.hidden)
  expect(document.activeElement).toBe(editor)
  expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
  const engine = (editor as HTMLElement & { editor: { commands: { clearContent: (emit: boolean) => void } } }).editor
  engine.commands.clearContent(true)
  await until('clearing the text restores the menu with keyboard closed', () => !editor.textContent?.trim() && !row.hasAttribute('hidden'))
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(ended).toHaveBeenCalledTimes(1)
})

it('panel search keeps focus while the composer menu stays put', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile>
    <ChatBottomDock reserve={false}><div data-chat-composer="">
      <PhoneComposerControlRow><PhoneComposerControl label="技能" testId="panel-search-skills" onClick={() => {}} /></PhoneComposerControlRow>
      <ChatMessageComposer chatId="panel-search" isGroupChat onSend={vi.fn(async () => {})} />
      <PhoneComposerSheet open onClose={() => {}} title="技能" testId="keyboard-search-sheet"><input aria-label="技能搜索" /></PhoneComposerSheet>
    </div></ChatBottomDock>
  </PhoneViewportShell></LocalizationProvider>)
  await page.getByRole('textbox', { name: '技能搜索' }).fill('检查')
  keyboard(true)
  const row = harness.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  expect(row.hidden).toBe(false)
  expect(row.getBoundingClientRect().height).toBe(32)
  await expect.element(page.getByRole('textbox', { name: '技能搜索' })).toBeVisible()
  expect(document.activeElement?.getAttribute('aria-label')).toBe('技能搜索')
  expect(harness.container.querySelector('[contenteditable]')?.textContent?.trim()).toBe('')
})

it.each([347, 390])('uses the same measured 280px slot for the keyboard, emoji and attachment at %spx', async width => {
  await page.viewport(width, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
    <div style={{ flex: 1, minHeight: 0 }} />
    <ChatBottomDock reserve={false}><div data-chat-composer="">
      <ChatMessageComposer chatId="keyboard-picker-height" isGroupChat
        onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
    </div></ChatBottomDock>
  </PhoneViewportShell></LocalizationProvider>)
  await until('real editor', () => !!harness!.container.querySelector('[contenteditable]'))
  const node = (selector: string) => harness!.container.querySelector<HTMLElement>(selector)
  const panel = () => node('[data-testid="chat-composer-phone-panel"]')
  const top = () => node('[data-slot="composer-input"]')!.getBoundingClientRect().top
  node('[contenteditable]')!.focus()
  keyboard(true)
  await page.viewport(width, 564)
  await until('the shell reflects the native keyboard height', () => node('.gg-phone-viewport-shell')!.getBoundingClientRect().height === 564)
  const send = () => node('[data-phone-send]')
  const editor = node('[contenteditable]') as HTMLElement & { editor: { commands: { setContent: (markup: string) => void } } }
  const draft = (markup: string) => editor.editor.commands.setContent(markup)
  const visibleSend = () => {
    const button = send()!
    const buttonBox = button.getBoundingClientRect()
    expect(buttonBox.top).toBeGreaterThanOrEqual(0)
    expect(buttonBox.bottom).toBeLessThanOrEqual(window.innerHeight)
    expect(button.contains(document.elementFromPoint(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2))).toBe(true)
  }
  expect(send()?.matches(':disabled')).toBe(true)
  draft('<p>一条消息</p>')
  await until('one-line Send is enabled', () => send()?.matches(':enabled') === true)
  visibleSend()
  draft('<p>第一行<br>第二行<br>第三行<br>第四行<br>第五行</p>')
  await until('the long draft is capped', () => node('[data-slot="composer-input"]')!.getBoundingClientRect().height === 118)
  visibleSend()
  draft('<p>一条消息</p>')
  await until('the composer is compact again', () => node('[data-slot="composer-input"]')!.getBoundingClientRect().height === 48)
  const bar = node('[data-slot="composer-bar"]')!
  const keys = () => [...bar.querySelectorAll('[data-phone-expressions], [data-phone-attachment]')]
  const inline = keys()
  expect(inline).toHaveLength(2)
  const expectSameKeys = () => {
    expect(keys()).toHaveLength(2)
    inline.forEach((key, index) => {
      expect(keys()[index]).toBe(key)
      expect(key.getBoundingClientRect().width).toBe(36)
    })
  }
  expectSameKeys()
  expect(node('[data-phone-composer-controls]')).toBeNull()
  const keyboardTop = top()
  const emoji = page.getByTestId('chat-composer-expressions')
  const attach = page.getByTestId('chat-composer-attach-menu')
  keyboard(false)
  await page.viewport(width, 844)
  expectSameKeys()
  await emoji.click()
  await until('the emoji picker takes the released slot', () => panel()?.getBoundingClientRect().height === 280)
  expect(top()).toBeCloseTo(keyboardTop, 0)
  await attach.click()
  await until('the attachment picker takes the same slot', () => !!node('[data-testid="chat-composer-attach-panel"]'))
  expect(panel()!.getBoundingClientRect().height).toBe(280)
  expect(top()).toBeCloseTo(keyboardTop, 0)
  await attach.click()
  await until('the trusted click restores focus', () => document.activeElement === node('[contenteditable]'))
  expect(panel()).not.toBeNull()
  keyboard(true)
  await page.viewport(width, 564)
  await until('the picker hands the slot back', () => !panel())
  expectSameKeys()
  expect(top()).toBeCloseTo(keyboardTop, 0)
  visibleSend()
  keyboard(false)
  await page.viewport(width, 844)
  await until('the native keyboard is closed', () => node('.gg-phone-viewport-shell')!.getBoundingClientRect().height === 844)
  visibleSend()
  draft('<p></p>')
  await until('empty draft disables Send', () => send()?.matches(':disabled') === true)
})
