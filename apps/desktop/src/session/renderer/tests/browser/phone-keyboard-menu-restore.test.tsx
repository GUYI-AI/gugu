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

// With photos to show, the attachment tray takes the whole keyboard slot.
vi.mock('@/mobile/phone-device/recentPhotos', () => ({
  recentPhotosAvailable: () => true, askForRecentPhotosOnce: async () => {}, readRecentPhotoThumbnail: async () => null,
  readRecentPhotos: async () => [{ id: '1', version: '1', name: 'photo-1.png', mime_type: 'image/png' }], readRecentPhotoFile: vi.fn(),
}))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-phone-shell') })
const keyboard = (visible: boolean) => window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible }))

it.each([false, true])('native keyboard dismissal shows the menu only if there is no text draft (draft=%s)', async hasText => {
  const group = true
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
    <div style={{ flex: 1, minHeight: 0 }}>Messages remain above the input</div>
    <ChatBottomDock reserve={false}><div data-chat-composer="">
      {group && <PhoneComposerControlRow><PhoneComposerControl label="话题" testId="keyboard-fixture-topics" onClick={() => {}} /></PhoneComposerControlRow>}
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
  await until('menu hidden during native input', () => row.hasAttribute('data-editing'))
  expect(row.getBoundingClientRect().height).toBe(0)
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' }))
  keyboard(false)
  await page.viewport(390, 844)
  await until('keyboard closes without overriding the draft', () => !row.hasAttribute('data-editing') && row.hasAttribute('hidden') === hasText)
  expect(row.getBoundingClientRect().height > 0).toBe(!hasText)
  expect(row.querySelectorAll('button')).toHaveLength(1)
  expect(document.activeElement).toBe(editor)
  expect(input.querySelector('[contenteditable]')).toBe(editor)
  expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  expect(input.getBoundingClientRect().top).toBe(initialTop)
  // Tapping an already-focused Android editor opens the IME without another focusin.
  keyboard(true)
  await until('native keyboard reopens without a focus change', () => row.hasAttribute('data-editing'))
  keyboard(false)
  await until('second dismissal obeys the draft', () => !row.hasAttribute('data-editing') && row.hasAttribute('hidden') === hasText)
  expect(document.activeElement).toBe(editor)
  expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
  const engine = (editor as HTMLElement & { editor: { commands: { clearContent: (emit: boolean) => void } } }).editor
  engine.commands.clearContent(true)
  await until('clearing the text restores the menu with keyboard closed', () => !editor.textContent?.trim() && !row.hasAttribute('hidden'))
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(ended).toHaveBeenCalledTimes(1)
})

it('panel search keeps working while the keyboard hides the composer menu', async () => {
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
  await until('keyboard hides the underlying menu', () => row.hasAttribute('hidden'))
  expect(row.getBoundingClientRect().height).toBe(0)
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
      <ChatMessageComposer chatId="keyboard-picker-height" signedPhoneGroup isGroupChat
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
  expect(send()).toBeNull()
  draft('<p>一条消息</p>')
  await until('one-line send has slid into its place', () => send()?.getAnimations().length === 0)
  visibleSend()
  draft('<p>第一行<br>第二行<br>第三行<br>第四行<br>第五行</p>')
  await until('the long draft is capped', () => node('[data-slot="composer-input"]')!.getBoundingClientRect().height === 156)
  visibleSend()
  draft('<p>一条消息</p>')
  await until('the composer is compact again', () => node('[data-slot="composer-input"]')!.getBoundingClientRect().height === 48)
  const keyboardTop = top()
  const emoji = page.getByTestId('chat-composer-expressions')
  const attach = page.getByTestId('chat-composer-attach-menu')
  await emoji.click()
  await until('the emoji picker is ready behind the keyboard', () => !!panel())
  expect(panel()!.getBoundingClientRect().height).toBe(0)
  expect(top()).toBeCloseTo(keyboardTop, 0)
  keyboard(false)
  await page.viewport(width, 844)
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
  expect(top()).toBeCloseTo(keyboardTop, 0)
  visibleSend()
  keyboard(false)
  await page.viewport(width, 844)
  await until('the native keyboard is closed', () => node('.gg-phone-viewport-shell')!.getBoundingClientRect().height === 844)
  visibleSend()
  draft('<p></p>')
  await until('empty draft hides Send', () => !send())
})
