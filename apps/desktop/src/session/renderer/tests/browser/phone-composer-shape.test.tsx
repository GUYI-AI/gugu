import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { AgentConversationComposer, AgentConversationView } from '@renderer/lib/chat/agent-conversation-view'
import { loadChatUi } from '@renderer/lib/chat/chat-transcript'
import { LocalizationProvider } from '@/i18n'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { publishRendererSession } from '@/lib/sessionPublication'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/session/renderer/features/apps/app-conversation.css'
import '@/mobile/phone-look.css'

// Stand-ins for the tray's two keys, at a key's size.
const key = { boxSizing: 'border-box', width: 44, height: 44, padding: 0, border: 0 } as const
const phoneKeys = () => <><button type="button" aria-label="Expressions" style={key} /><button type="button" aria-label="Attach" style={key} /></>

vi.mock('@/components/chat/useConversationOptions', () => ({ useConversationOptions: () => ({
  props: { permissionModeOptions: { full: { name: '完全访问' } }, selectedPermissionMode: 'full', modelOptions: { default: { name: 'Default' } }, selectedModel: 'default' },
  confirmation: null, steers: false,
}) }))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null }) }))

let harness: ReturnType<typeof createReactHarness> | null = null
let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  harness?.cleanup()
  harness = null
  root?.unmount()
  host?.remove()
  root = null
  host = null
})

it('a direct message draft keeps the keys inline and leaves room for Expand after wrapping', async () => {
  await page.viewport(320, 640)
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  root = createRoot(host)
  root.render(<LocalizationProvider><ChatMessageComposer onSend={vi.fn(async () => {})} /></LocalizationProvider>)
  await until('inline draft mounted', () => !!host?.querySelector('[data-phone-inline-tools] [contenteditable]'))
  const bar = host.querySelector('[data-slot="composer-bar"]')!
  const rect = (key: string) => bar.querySelector(key)!.getBoundingClientRect()
  expect(bar.querySelector('[data-phone-send]')!.matches(':disabled,[data-disabled]')).toBe(true)
  expect(rect('[data-phone-attachment]').right).toBeLessThanOrEqual(rect('[contenteditable]').left)
  expect(rect('[contenteditable]').right).toBeLessThanOrEqual(rect('[data-phone-expressions]').left)
  expect(rect('[data-phone-expressions]').right).toBeLessThanOrEqual(rect('[data-voice-microphone]').left)
  await page.getByTestId('chat-composer').fill('自动换行后超过三行才显示放大按钮。'.repeat(5))
  await until('expanded tools', () => !!bar.querySelector('[data-phone-editor-toggle]'))
  expect(rect('[data-phone-attachment]').right).toBeLessThanOrEqual(rect('[data-phone-editor-toggle]').left)
  expect(rect('[contenteditable]').bottom).toBeLessThanOrEqual(rect('[data-phone-send]').top)
})

// owner 10-28 手机试用:多打几行,输入框被 9999px 圆角压成了一个圆。
it('a multi-line phone composer grows into a rounded rectangle, not a circle', async () => {
  await page.viewport(390, 844)
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.style.cssText = 'width:370px'
  root = createRoot(host)
  root.render(
    <LocalizationProvider>
      <ChatMessageComposer onSend={vi.fn(async () => {})} isGroupChat />
    </LocalizationProvider>,
  )
  await until('the phone composer has mounted', () => !!host?.querySelector('[data-slot="composer"][data-mobile] [contenteditable]'))
  const box = host.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const radius = () => Number.parseFloat(getComputedStyle(box).borderTopLeftRadius)
  const oneLine = box.getBoundingClientRect().height
  expect(radius(), 'one line is still a capsule').toBeGreaterThanOrEqual(oneLine / 2 - 1)

  await page.getByTestId('chat-composer').fill('一\n二\n三\n四\n五')
  await until('five lines grow the composer', () => box.getBoundingClientRect().height > oneLine * 2)
  const { height, width } = box.getBoundingClientRect()
  expect(radius()).toBeLessThan(height / 4)
  expect(width, 'the box keeps its width while it grows').toBeGreaterThan(height)
})

function rgbOf(css: string): number[] {
  const srgb = css.match(/color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/)
  if (srgb) return [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])]
  const m = css.match(/rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)/)
  if (!m) throw new Error(`unparsed color: ${css}`)
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255]
}
function contrast(a: number[], b: number[]): number {
  const lum = (c: number[]) => {
    const [r, g, bl] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** 计算后的颜色的不透明度:rgb() = 1;rgba(..., a) / color(srgb ... / a) = a。 */
function alphaOf(css: string): number {
  const slash = css.match(/\/\s*([\d.]+)\s*\)$/)
  if (slash) return Number(slash[1])
  const rgba = css.match(/^rgba\([^)]*,\s*([\d.]+)\)$/)
  return rgba ? Number(rgba[1]) : 1
}

// owner 10-28 手机试用:输入框完全透明,后面滚过的消息和输入的字叠在一起。
// owner 11-17: the rows above the input float like desktop; only the input itself is backed.
it.each(['dark', 'light'] as const)('%s: the phone composer floats over messages and only the input is backed', async (theme) => {
  await page.viewport(390, 844)
  if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light')
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.setAttribute('data-ta-scope', '')
  // A chat's surface, as every phone chat draws its composer.
  host.setAttribute('data-phone-chat-surface', '')
  host.style.cssText = 'position:relative;width:390px;height:600px;display:flex;flex-direction:column;overflow:hidden;background:var(--ta-app-bg);color:var(--fg)'
  root = createRoot(host)
  root.render(
    <LocalizationProvider>
      <div data-test-messages="" data-chat-dock-reads="" style={{ flex: 1, minHeight: 0, overflow: 'auto', fontSize: 40, lineHeight: '48px' }}>{Array.from({ length: 14 }, (_, index) => <p key={index}>消息 message {index}</p>)}</div>
      <ChatBottomDock reserve={false}>
        <div data-chat-composer="" style={{ padding: '8px 8px max(8px, env(safe-area-inset-bottom))' }}>
          <ChatMessageComposer onSend={vi.fn(async () => {})} isGroupChat />
        </div>
      </ChatBottomDock>
    </LocalizationProvider>,
  )
  await until('the phone composer has mounted', () => !!host?.querySelector('[data-slot="composer"][data-mobile] [contenteditable]'))
  const dock = host.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
  const input = host.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  // F38: the glass card sits over the dock fade.
  const bar = host.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  const band = getComputedStyle(bar)
  expect(alphaOf(band.backgroundColor)).toBeCloseTo(0.8)
  expect(band.backdropFilter).toContain('blur(20px)')
  expect(bar.getBoundingClientRect().top, 'the backing starts at the input, not at the rows above it').toBe(input.getBoundingClientRect().top)
  expect(bar.getBoundingClientRect().bottom, 'the glass covers the input').toBeGreaterThanOrEqual(input.getBoundingClientRect().bottom)
  expect(alphaOf(getComputedStyle(dock.lastElementChild!, '::before').backgroundColor), 'the dock row itself is not backed').toBe(0)
  const list = host.querySelector<HTMLElement>('[data-test-messages]')!
  expect(getComputedStyle(dock).position, 'the phone dock floats like desktop').toBe('absolute')
  await until('the list reserves the measured dock height', () => Number.parseFloat(getComputedStyle(list).getPropertyValue('--chat-dock-h')) === dock.offsetHeight)
  expect(list.getBoundingClientRect().bottom, 'messages run under the floating dock').toBe(host.getBoundingClientRect().bottom)
  await page.getByTestId('chat-composer').fill('Typed text stays readable')
  const editor = host.querySelector<HTMLElement>('[contenteditable]')!
  const pixel = document.createElement('canvas').getContext('2d')!
  for (const paint of [getComputedStyle(host).backgroundColor, band.backgroundColor]) {
    pixel.fillStyle = paint
    pixel.fillRect(0, 0, 1, 1)
  }
  const surface = Array.from(pixel.getImageData(0, 0, 1, 1).data, n => n / 255)
  expect(contrast(rgbOf(getComputedStyle(editor).color), surface), 'the typed text reads on the input').toBeGreaterThanOrEqual(4.5)
  list.scrollTop = list.scrollHeight
  await page.screenshot({ path: `phone-composer-backing-${theme}.png` })
})


it.each(['dark', 'light'] as const)('%s: the shared agent composer keeps phone glass separate from the desktop fade', async (theme) => {
  await page.viewport(390, 844)
  if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light')
  const { createChatContext, createChatState } = await loadChatUi()
  const context = createChatContext({ locale: () => 'en-US' })
  const state = createChatState(context)
  host = document.body.appendChild(document.createElement('div'))
  host.setAttribute('data-phone-shell', '')
  host.setAttribute('data-ta-scope', '')
  host.style.cssText = 'position:relative;width:390px;height:600px;overflow:hidden;background:var(--bg)'
  root = createRoot(host)
  try {
    root.render(
      <LocalizationProvider>
        <AgentConversationView context={context} state={state} composerPlacement="bottom"
          style={{ position: 'absolute', inset: 0 }}
          composerContent={<MessageProvider locale="en-US" translate={translateSessionMessage}><AgentConversationComposer mobile phoneActions onSubmit={vi.fn()}
            phoneChatActions={phoneKeys} /></MessageProvider>} />
      </LocalizationProvider>,
    )
    await until('the shared phone composer has mounted', () => !!host?.querySelector('[data-chat-composer-placement="bottom"] [contenteditable]'))
    const layer = host.querySelector<HTMLElement>('[data-chat-composer-placement="bottom"]')!
    const row = layer.lastElementChild!
    const bar = row.querySelector('[data-slot="composer-bar"]')!
    const input = row.querySelector('[data-slot="composer-input"]')!.getBoundingClientRect()
    const backing = bar.getBoundingClientRect()
    expect(alphaOf(getComputedStyle(bar).backgroundColor)).toBeCloseTo(0.8)
    expect(getComputedStyle(bar).backdropFilter).toContain('blur(20px)')
    expect(backing.left).toBeLessThanOrEqual(input.left)
    expect(backing.right).toBeGreaterThanOrEqual(input.right)
    expect(backing.top).toBeLessThanOrEqual(input.top)
    expect(backing.bottom).toBeGreaterThanOrEqual(input.bottom)
    expect(alphaOf(getComputedStyle(row.querySelector('[data-slot="composer"]')!).backgroundColor), 'the glass can sample the rows behind it').toBe(0)
    expect(getComputedStyle(row, '::before').content, 'the rows above the input stay see-through').toBe('none')
    expect(row.getBoundingClientRect().height).toBeGreaterThan(0)
    expect(getComputedStyle(layer, '::after').content).toBe('none')
    host.removeAttribute('data-phone-shell')
    const desktopFade = getComputedStyle(layer, '::after')
    expect(desktopFade.backdropFilter, 'desktop has no phone glass').toBe('none')
    expect(desktopFade.bottom).toBe('0px')
    expect(desktopFade.backgroundImage).toContain('linear-gradient')
    expect(Number.parseFloat(desktopFade.width)).toBe(layer.getBoundingClientRect().width)
  } finally {
    root.unmount()
    root = null
    state.dispose()
    context.dispose()
  }
})

it.each(['dark', 'light'] as const)('%s: the phone keeps the desktop Stop face and square clear of the Send overlay', async (theme) => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-theme', theme)
  const { createChatContext, createChatState } = await loadChatUi()
  const context = createChatContext({ locale: () => 'en-US' })
  const state = createChatState(context)
  host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:relative;width:390px;height:600px'
  root = createRoot(host)
  try {
    const face = async (mobile: boolean) => {
      host!.toggleAttribute('data-phone-shell', mobile)
      root!.render(<LocalizationProvider>
        <AgentConversationView context={context} state={state} composerPlacement="bottom" style={{ position: 'absolute', inset: 0 }}
          composerContent={<MessageProvider locale="en-US" translate={translateSessionMessage}>
            <AgentConversationComposer isWorking onStop={vi.fn()} onSubmit={vi.fn()} mobile={mobile} phoneChatActions={mobile ? phoneKeys : undefined} />
          </MessageProvider>} />
      </LocalizationProvider>)
      const selector = mobile ? '[data-phone-chat-draft]' : '[data-slot="composer"]:not([data-mobile])'
      const stop = () => host!.querySelector(`${selector} [data-composer-action="stop"]`)
      await until('running session shows Stop', () => !!stop())
      const button = stop()!
      const square = button.querySelector('span[aria-hidden]')!
      const style = getComputedStyle(button)
      const icon = getComputedStyle(square)
      expect(getComputedStyle(button, '::before').content).toBe('none')
      expect(icon.backgroundColor).not.toBe(style.backgroundColor)
      return [style.backgroundColor, icon.backgroundColor, icon.width, icon.height]
    }
    const desktop = await face(false)
    expect(await face(true)).toEqual(desktop)
  } finally {
    root.unmount()
    root = null
    state.dispose()
    context.dispose()
  }
})

it.each([320, 390])('keeps permission, model and send controls separate on a %ipx agent composer', async (width) => {
  await page.viewport(width, 844)
  publishRendererSession('SIGNED_IN', { user: { id: 'user-1' } } as never)
  harness = createReactHarness()
  harness.container.setAttribute('data-phone-shell', '')
  harness.container.style.cssText = `width:${width}px;height:800px;display:flex;flex-direction:column`
  await renderWithAppProviders(harness, <SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="device"
    sessionId="shape-session" agentName="Codex" harness="codex" sessionRuntime="acp" respondingItemId={null}
    onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false} onStop={vi.fn()}
    stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  host = harness.container as HTMLDivElement
  await until('the agent options have mounted', () => !!host?.querySelector('[data-slot="composer-permission-mode"]'))
  const permission = host.querySelector<HTMLElement>('[data-slot="composer-permission-mode"]')!.closest('button')!
  const input = host.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const model = host.querySelector<HTMLElement>('[data-testid="composer-model-trigger"]')!
  const inputEditor = input.querySelector<HTMLElement>('[contenteditable]')!
  ;(inputEditor as HTMLElement & { editor: { commands: { setContent: (html: string) => void } } }).editor.commands.setContent('<p>第一行</p><p>第二行</p>')
  await until('the draft adds Send', () => !!host?.querySelector('[data-phone-send]'))
  // Send grows in and the keys slide to make its room; measure the row once it has settled.
  await until('Send has settled', () => !host?.querySelector('[data-phone-send-motion]'))
  const send = host.querySelector<HTMLElement>('[data-phone-send]')!
  const controls = [permission, send, model]
  for (const [index, control] of controls.entries()) {
    const box = control.getBoundingClientRect()
    expect(box.width).toBeGreaterThan(0)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
    for (const other of controls.slice(index + 1)) {
      const next = other.getBoundingClientRect()
      const overlap = Math.min(box.right, next.right) - Math.max(box.left, next.left) > 1
        && Math.min(box.bottom, next.bottom) - Math.max(box.top, next.top) > 1
      expect(overlap, 'each option and the send button keeps its own visible target').toBe(false)
    }
  }
  const editor = input.querySelector<HTMLElement>('[contenteditable]')!.getBoundingClientRect()
  // The group's draft: the text has the input's width, and the keys with Send are the row under it.
  expect(editor.right).toBeLessThanOrEqual(input.getBoundingClientRect().right)
  expect(editor.bottom).toBeLessThanOrEqual(send.getBoundingClientRect().top)
})
