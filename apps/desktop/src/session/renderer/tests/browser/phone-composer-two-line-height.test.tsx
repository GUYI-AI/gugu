import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-phone-shell') })

for (const width of [320, 390]) for (const theme of ['dark', 'light'] as const) {
  it(`${width}px ${theme}: one to three text lines fit the input and the keys keep their own hit targets`, async () => {
    await page.viewport(width, 844)
    writeThemePreference(theme)
    document.documentElement.setAttribute('data-phone-shell', '')
    harness = createReactHarness()
    Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' })
    const send = vi.fn(async () => {})
    await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><ChatBottomDock reserve={false}>
      <ChatMessageComposer isGroupChat onSend={send} onSendAttachments={vi.fn(async () => {})} />
    </ChatBottomDock></LocalizationProvider></ThemeProvider>)
    await until('mounted production editor', () => !!harness!.container.querySelector('[contenteditable]'))
    await document.fonts.ready
    const composer = harness.container.querySelector<HTMLElement>('[data-phone-capsule]')!
    const editor = composer.querySelector<HTMLElement>('[contenteditable]')!
    const input = composer.querySelector<HTMLElement>('[data-slot="composer-input"]')!
    const engine = (editor as HTMLElement & { editor: { commands: { setContent: (html: string) => void } } }).editor
    const line = Number.parseFloat(getComputedStyle(editor).lineHeight)
    expect(line).toBeGreaterThan(0)
    // The text's inset above and below: padding plus the border the capsule draws it with (it scrolls its own text).
    const inset = () => {
      const style = getComputedStyle(input)
      return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce((sum, value) => sum + Number.parseFloat(value), 0)
    }
    const setLines = async (count: number) => {
      engine.commands.setContent(Array.from({ length: count }, (_, i) => `<p>第${i + 1}行</p>`).join(''))
      await until(`${count} paragraphs and line state`, () => editor.children.length === count
        && composer.hasAttribute('data-phone-multiline') === (count > 1))
    }
    const fits = (count: number) => vi.waitFor(() => {
      expect(Math.abs(input.getBoundingClientRect().height - (count * line + inset()))).toBeLessThanOrEqual(1)
      expect(input.scrollHeight).toBeLessThanOrEqual(input.clientHeight + 1)
    })
    // F38 has an inline first line and a 36px action band below the text for multiline input (5/9 compact draft).
    const mic = () => composer.querySelector<HTMLElement>('[data-voice-microphone]')!
    const checkKeys = async (multiline: boolean) => {
      await until('Send has finished entering', () => !composer.querySelector('[data-phone-send-motion]'))
      const controls = [mic(), composer.querySelector<HTMLElement>('[data-phone-send]')!]
      const keys = controls.map(node => node.getBoundingClientRect())
      const inputBox = input.getBoundingClientRect()
      const bandTop = inputBox.bottom - Number.parseFloat(getComputedStyle(input).borderBottomWidth)
      for (const [index, key] of keys.entries()) {
        expect([key.width, key.height]).toEqual([36, 32])
        if (multiline) expect(key.top - 2).toBeGreaterThanOrEqual(bandTop)
        else expect(key.left).toBeGreaterThanOrEqual(inputBox.right)
        expect(key.bottom).toBe(keys[0]!.bottom)
        if (index) expect(keys[index - 1]!.right).toBeLessThanOrEqual(key.left)
        for (const y of [key.top - 1.5, key.top + key.height / 2, key.bottom + 1.5]) {
          expect(controls[index]!.contains(document.elementFromPoint(key.left + key.width / 2, y))).toBe(true)
        }
        for (const x of [key.left + 1, key.right - 1]) {
          expect(controls[index]!.contains(document.elementFromPoint(x, key.top + key.height / 2)), 'horizontal hit stays in its own column').toBe(true)
        }
      }
    }
    await setLines(1)
    await fits(1)
    const oneHeight = input.getBoundingClientRect().height
    expect(composer.querySelector('[data-phone-editor-toggle]')).toBeNull()
    await checkKeys(false)
    await setLines(2)
    await fits(2)
    expect(composer.querySelector('[data-phone-editor-toggle]')).toBeNull()
    await checkKeys(true)
    await page.screenshot({ element: harness.container, path: '__screenshots__/owner-phone-regression/H-shared-composer-' + width + '-' + theme + '-two-lines.png' })
    await setLines(3)
    await fits(3)
    await checkKeys(true)
    const toggle = () => composer.querySelector('[data-phone-editor-toggle]')
    expect(toggle()).toBeNull()
    await setLines(4)
    await until('four lines can expand', () => !!toggle())
    await setLines(3)
    await until('three lines hide Expand again', () => !toggle())
    await setLines(2)
    await fits(2)
    await setLines(1)
    await vi.waitFor(() => expect(Math.abs(input.getBoundingClientRect().height - oneHeight)).toBeLessThanOrEqual(1))
    expect(composer.querySelector('[contenteditable]'), 'line changes preserve the mounted editor').toBe(editor)
    expect(send).not.toHaveBeenCalled()
  })
}

it('pinyin being composed keeps the one-line composer; words being dictated still grow it', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' })
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer isGroupChat onSend={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider></ThemeProvider>)
  await until('mounted production editor', () => !!harness!.container.querySelector('[contenteditable]'))
  await document.fonts.ready
  const composer = harness.container.querySelector<HTMLElement>('[data-phone-capsule]')!
  const editor = composer.querySelector<HTMLElement>('[contenteditable]')!
  const ime = cdp() as unknown as { send: (method: string, params: unknown) => Promise<unknown> }
  const compose = (text: string) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  const painted = () => new Promise(resolve => setTimeout(resolve, 60))
  await userEvent.click(editor)
  await userEvent.keyboard('测试一下拼音到行尾')
  await painted()
  const height = composer.offsetHeight
  const pinyin = 'zhongwen shurufa hen changde yiju'
  for (const length of [8, 16, pinyin.length, 16, 8, pinyin.length]) {
    await compose(pinyin.slice(0, length))
    await painted()
    expect([length, composer.offsetHeight, composer.hasAttribute('data-phone-multiline')]).toEqual([length, height, false])
  }
  await compose('这是一句很长的听写内容，说到一半还没有结束，输入框要跟着长高')
  await until('dictated words take more lines', () => composer.hasAttribute('data-phone-multiline') && composer.offsetHeight > height)
})
