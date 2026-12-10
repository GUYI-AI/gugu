import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { mirrorDocument } from '@renderer/lib/aux-document'
import type { GroupRosterCandidate } from '@/lib/mention'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const roster: GroupRosterCandidate[] = Array.from({ length: 16 }, (_, index) => ({
  id: 'fixture-agent-' + index, name: 'Test agent ' + (index + 1), type: 'agent',
}))
let previousTheme = readThemePreference()
let root: Root | undefined
let mount: HTMLElement | undefined
let surface: HTMLElement | undefined
let popupLayer: HTMLElement | undefined
let frame: HTMLIFrameElement | undefined
let unmirror: (() => void) | undefined

afterEach(() => {
  root?.unmount()
  unmirror?.()
  mount?.remove()
  surface?.remove()
  popupLayer?.remove()
  frame?.remove()
  frame = undefined
  delete document.documentElement.dataset.phoneShell
  writeThemePreference(previousTheme)
})

function renderComposer(mode: 'pop-out' | 'main' | 'phone', theme: 'light' | 'dark') {
  previousTheme = readThemePreference()
  writeThemePreference(theme)
  if (mode === 'phone') document.documentElement.dataset.phoneShell = 'true'
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  if (mode === 'pop-out') {
    // The real AuxWindowHost uses a second Window/Document, mirrored styles, and a sibling portal layer.
    // An iframe gives those same CSS viewport/DOM boundaries in the headless browser, without Electron or live data.
    frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;left:24px;top:24px;width:1040px;height:770px;border:0'
    document.body.append(frame)
  }
  const doc = frame?.contentDocument ?? document
  if (frame) unmirror = mirrorDocument(document, doc)
  const host = doc.createElement('div')
  host.className = 'gugu-skin'
  host.style.cssText = 'position:fixed;inset:0;overflow:hidden;background:var(--bg);color:var(--fg)'
  const layer = doc.createElement('div')
  layer.className = 'gugu-skin'
  surface = host
  popupLayer = layer
  doc.body.append(host, layer)
  root.render(createPortal(
    <UiPortalContainerProvider value={layer}>
      <ThemeProvider><LocalizationProvider>
        <div style={{ padding: '24px 0', textAlign: 'center' }}>Test group topic</div>
        <div style={{ position: 'absolute', insetInline: mode === 'phone' ? 12 : 252, bottom: 12 }}>
          <ChatMessageComposer onSend={vi.fn(async () => {})} isGroupChat groupMembers={roster} />
        </div>
      </LocalizationProvider></ThemeProvider>
    </UiPortalContainerProvider>, host,
  ))
  return doc
}

function measure(doc: Document) {
  const bar = doc.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  const menu = doc.querySelector<HTMLElement>('[data-slot="composer-menu"]')!
  const first = menu.querySelector<HTMLElement>('[data-popup-item-index="0"]')!
  const list = menu.querySelector<HTMLElement>('[data-growing-list]')!
  return {
    span: window.innerHeight - doc.defaultView!.innerHeight,
    composer: bar.getBoundingClientRect(),
    menu: menu.getBoundingClientRect(),
    first: first.getBoundingClientRect(),
    list: list.getBoundingClientRect(),
  }
}

it.each([
  ['pop-out', 'light'], ['pop-out', 'dark'], ['main', 'light'], ['main', 'dark'], ['phone', 'light'], ['phone', 'dark'],
] as const)('keeps the %s group topic mention picker above the %s composer', async (mode, theme) => {
  await page.viewport(mode === 'phone' ? 390 : 1120, 900)
  const doc = renderComposer(mode, theme)
  await until('real TipTap composer', () => !!doc.querySelector('[data-testid="chat-composer"][contenteditable]'))
  const editor = doc.querySelector<HTMLElement>('[data-testid="chat-composer"][contenteditable]')!
  editor.focus()
  const measurements = []
  for (const multiline of [false, true]) {
    if (multiline) await userEvent.keyboard('{Escape}{Backspace}First line{Shift>}{Enter}{/Shift}Second line{Shift>}{Enter}{/Shift}')
    await userEvent.keyboard('@')
    await until('the owned document renders the first row', () => Boolean(doc.querySelector('[data-popup-item-index="0"]')))
    if (frame) expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
    await untilStable('the menu entrance settles', () => measure(doc).menu.bottom)
    const geometry = measure(doc)
    measurements.push(geometry)
  }
  const [single, multi] = measurements
  expect(multi!.composer.top).toBeLessThan(single!.composer.top)
  for (const { composer, menu, first, list } of measurements) {
    expect(Math.abs(menu.bottom - composer.top)).toBeLessThanOrEqual(1)
    expect(first.top).toBeGreaterThanOrEqual(Math.max(0, list.top) - 1)
    expect(first.bottom).toBeLessThanOrEqual(list.bottom + 1)
  }
  if (frame) {
    frame.style.height = '205px'
    await until('open menu follows a resize in its own document', () => {
      const { composer, menu } = measure(doc)
      return composer.top < multi!.composer.top && Math.abs(menu.bottom - composer.top) <= 1
    })
    const { menu, first, list } = measure(doc)
    expect(menu.top).toBeGreaterThanOrEqual(-1)
    expect(first.top).toBeGreaterThanOrEqual(list.top - 1)
    expect(first.bottom).toBeLessThanOrEqual(list.bottom + 1)
    expect(doc.querySelector('[data-growing-list]')!.scrollHeight).toBeGreaterThan(list.height)
  }
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await until('selecting a candidate still inserts an actual mention', () => !!editor.querySelector('[data-mention-id]'))
})
