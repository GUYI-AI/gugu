import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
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
  it(`${width}px ${theme}: one to three text lines fit the input and the keys stay a row under it`, async () => {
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
    // The group's composer: the input holds only text (and Expand in its band once there is more than a line); the
    // microphone, expressions, paperclip and Send are a row of 44px keys under it, whatever the draft.
    const mic = () => composer.querySelector<HTMLElement>('[data-voice-microphone]')!
    const keysUnder = () => {
      const keys = [mic(), composer.querySelector<HTMLElement>('[data-phone-expressions]')!, composer.querySelector<HTMLElement>('[data-phone-attachment]')!,
        composer.querySelector<HTMLElement>('[data-phone-send]')!].map(node => node.getBoundingClientRect())
      const bottom = input.getBoundingClientRect().bottom
      for (const [index, key] of keys.entries()) {
        expect(key.height).toBe(44)
        expect(key.top).toBeGreaterThanOrEqual(bottom)
        expect(key.bottom).toBe(keys[0]!.bottom)
        if (index) expect(keys[index - 1]!.right).toBeLessThanOrEqual(key.left)
      }
    }
    await setLines(1)
    await fits(1)
    const oneHeight = input.getBoundingClientRect().height
    expect(composer.querySelector('[data-phone-editor-toggle]')).toBeNull()
    keysUnder()
    await setLines(2)
    await fits(2)
    const expand = composer.querySelector<HTMLElement>('[data-phone-editor-toggle]')!
    expect(expand.getBoundingClientRect().bottom).toBeLessThanOrEqual(input.getBoundingClientRect().bottom)
    keysUnder()
    await page.screenshot({ element: harness.container, path: '__screenshots__/owner-phone-regression/H-shared-composer-' + width + '-' + theme + '-two-lines.png' })
    await setLines(3)
    await fits(3)
    keysUnder()
    await setLines(2)
    await fits(2)
    await setLines(1)
    await vi.waitFor(() => expect(Math.abs(input.getBoundingClientRect().height - oneHeight)).toBeLessThanOrEqual(1))
    expect(composer.querySelector('[contenteditable]'), 'line changes preserve the mounted editor').toBe(editor)
    expect(send).not.toHaveBeenCalled()
  })
}
