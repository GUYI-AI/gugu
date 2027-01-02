import { CHAT_COMPOSER_EDGE_FADE_PX } from '@gugu/session-chat-ui/layout-geometry'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, PromptLinkResolverContext, type PromptLinkResolver } from '@gugu/session-ui/react/components'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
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

const id = '11111111-2222-4333-8444-555555555555'
const inputText = '请看 gugu-file://' + id + ' 的验收结果。'
const name = '验收清单.md'
let harness: ReturnType<typeof createReactHarness> | undefined

afterEach(() => {
  harness?.cleanup()
  harness = undefined
  document.documentElement.removeAttribute('data-phone-shell')
  vi.restoreAllMocks()
})

function paste(input: HTMLElement) {
  const data = new DataTransfer()
  data.setData('text/plain', inputText)
  input.focus()
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}

function GroupInput() {
  return <ChatBottomDock reserve={false}><ChatMessageComposer chatId={id} isGroupChat
    onSend={async () => {}} onSendAttachments={async () => {}} /></ChatBottomDock>
}

function SessionInput({ theme }: { theme: 'light' | 'dark' }) {
  return <SessionUiTheme theme={theme}><SessionLocalizationProvider><div className="gugu-skin">
    <ChatComposer onSubmit={() => {}} />
  </div></SessionLocalizationProvider></SessionUiTheme>
}

function setPhone(phone: boolean) {
  document.documentElement.toggleAttribute('data-phone-shell', phone)
}

const cases = [
  { kind: 'group', width: 1120, theme: 'light' },
  { kind: 'group', width: 1120, theme: 'dark' },
  { kind: 'session', width: 1120, theme: 'light' },
  { kind: 'session', width: 1120, theme: 'dark' },
  { kind: 'group', width: 390, theme: 'light' },
  { kind: 'group', width: 390, theme: 'dark' },
] as const

for (const { kind, width, theme } of cases) {
  it('renders a copied file in ' + kind + '/' + width + '/' + theme, async () => {
    await page.viewport(width, 720)
    writeThemePreference(theme)
    setLocalePreference('zh-CN')
    setPhone(width < 500)
    harness = createReactHarness()
    const host = harness.container
    Object.assign(host.style, { position: 'fixed', insetInline: '0', bottom: '16px', marginInline: 'auto', width: 'min(100%, 810px)',
      minHeight: '100px', background: 'var(--background)', display: 'flex', flexDirection: 'column', justifyContent: 'end' })
    let available = false
    const resolve: PromptLinkResolver = async () => available ? { name, mark: 'file' } : null
    await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
      <PromptLinkResolverContext.Provider value={resolve}>
        {kind === 'group' ? <GroupInput /> : <SessionInput theme={theme} />}
      </PromptLinkResolverContext.Provider>
    </LocalizationProvider></ThemeProvider>)
    const input = await page.getByTestId(kind === 'group' ? 'chat-composer' : 'prompt-editor').element() as HTMLElement
    await document.fonts.ready
    paste(input)
    await until('plain baseline rendered', () => input.textContent?.includes(inputText) ?? false)
    await page.screenshot({ element: host, animations: 'disabled', path: '__screenshots__/gugu-composer-links/' + kind + '-' + width + '-' + theme + '-plain.png' })
    const mod = /Mac/.test(navigator.platform) ? 'Meta' : 'Control'
    await userEvent.keyboard('{' + mod + '>}a{/' + mod + '}')
    available = true
    paste(input)
    await until('named real atom rendered', () => input.querySelector('[data-mention-kind=link][data-link-mark=file]')?.textContent === name)
    expect(input.querySelectorAll('[data-mention-kind=link][data-link-mark=file]')).toHaveLength(1)
    expect(input.querySelector('a')).toBeNull()
    await page.screenshot({ element: host, animations: 'disabled', path: '__screenshots__/gugu-composer-links/' + kind + '-' + width + '-' + theme + '-named.png' })
  })
}

it.each(['light', 'dark'] as const)('backs the desktop group and topic card through the bottom gap (%s)', async theme => {
  await page.viewport(920, 720)
  writeThemePreference(theme)
  setPhone(false)
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0' })
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><GroupInput /></LocalizationProvider></ThemeProvider>)
  const dock = harness.container.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
  const card = dock.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  const checkEdges = () => {
    const box = dock.getBoundingClientRect()
    const frame = card.getBoundingClientRect()
    const fade = getComputedStyle(dock, '::after')
    expect(box.width).toBeGreaterThan(frame.width)
    expect(parseFloat(fade.width)).toBeCloseTo(box.width)
    expect(fade.backgroundImage).toContain('linear-gradient')
    expect(box.top + parseFloat(fade.top)).toBeCloseTo(frame.top - CHAT_COMPOSER_EDGE_FADE_PX)
    expect(fade.bottom).toBe('0px')
    expect(fade.pointerEvents).toBe('none')
  }
  checkEdges()
  const height = card.offsetHeight
  await page.getByTestId('chat-composer').fill('one\ntwo\nthree')
  await until('the draft grows', () => card.offsetHeight > height)
  checkEdges()
})
