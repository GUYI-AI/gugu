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

function readCaret(doc: Document) {
  const suggestion = doc.querySelector('.suggestion')!
  const range = doc.createRange()
  range.selectNodeContents(suggestion)
  return range.getBoundingClientRect()
}

function measure(doc: Document) {
  const bar = doc.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
  const menu = doc.querySelector<HTMLElement>('[data-slot="composer-menu"]')!
  const first = menu.querySelector<HTMLElement>('[data-popup-item-index="0"]')!
  const list = menu.querySelector<HTMLElement>('[data-growing-list]')!
  return {
    viewportHeight: doc.defaultView!.innerHeight,
    caret: readCaret(doc),
    composer: bar.getBoundingClientRect(),
    menu: menu.getBoundingClientRect(),
    first: first.getBoundingClientRect(),
    list: list.getBoundingClientRect(),
  }
}

async function openMenus(mode: 'pop-out' | 'main' | 'phone', theme: 'light' | 'dark') {
  await page.viewport(mode === 'phone' ? 390 : 1120, 900)
  const doc = renderComposer(mode, theme)
  await until('real TipTap composer', () => !!doc.querySelector('[data-testid="chat-composer"][contenteditable]'))
  const editor = doc.querySelector<HTMLElement>('[data-testid="chat-composer"][contenteditable]')!
  editor.focus()
  const measurements = []
  for (const multiline of [false, true]) {
    if (multiline) {
      await userEvent.keyboard('{Escape}{Backspace}First line{Shift>}{Enter}{/Shift}Second line{Shift>}{Enter}{/Shift}')
      // A phone composer grows in a motion; the docked list is placed against the box it has once settled.
      await untilStable('the composer settles at its new height', () => doc.querySelector<HTMLElement>('[data-slot="composer"]')!.getBoundingClientRect().top)
    }
    await userEvent.keyboard('@')
    await until('the owned document renders the first row', () => Boolean(doc.querySelector('[data-popup-item-index="0"]')))
    if (frame) expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
    await untilStable('the menu entrance settles', () => measure(doc).menu.bottom)
    measurements.push({ ...measure(doc), box: doc.querySelector<HTMLElement>('[data-slot="composer"]')!.getBoundingClientRect() })
  }
  const [single, multi] = measurements
  expect(multi!.composer.top).toBeLessThan(single!.composer.top)
  for (const { menu, first, list, viewportHeight } of measurements) {
    expect(menu.top).toBeGreaterThanOrEqual(0)
    expect(menu.bottom).toBeLessThanOrEqual(viewportHeight)
    expect(first.top).toBeGreaterThanOrEqual(list.top - 1)
    expect(first.bottom).toBeLessThanOrEqual(list.bottom + 1)
  }
  return { editor, measurements }
}

async function insertFirstCandidate(editor: HTMLElement) {
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await until('selecting a candidate still inserts an actual mention', () => !!editor.querySelector('[data-mention-id]'))
}

it.each([
  ['pop-out', 'light'], ['pop-out', 'dark'], ['main', 'light'], ['main', 'dark'],
] as const)('positions the %s group mention picker at its caret in %s theme', async (mode, theme) => {
  const { editor, measurements } = await openMenus(mode, theme)
  for (const { caret, menu, viewportHeight } of measurements) {
    const spaceBelow = viewportHeight - caret.bottom
    const above = spaceBelow < 200 && caret.top > spaceBelow
    expect(Math.abs(menu.left - caret.left)).toBeLessThanOrEqual(1)
    expect(Math.abs(above ? menu.bottom - caret.top + 4 : menu.top - caret.bottom - 4)).toBeLessThanOrEqual(1)
  }
  await insertFirstCandidate(editor)
})

// On a phone the list is docked to the composer box: as wide as it and right above it, so it never reaches down into
// the keyboard under the composer, whatever line the caret is on.
it.each(['light', 'dark'] as const)('docks the phone group mention picker above its composer, as wide as it, in %s theme', async (theme) => {
  const { editor, measurements } = await openMenus('phone', theme)
  for (const { menu, box } of measurements) {
    expect(Math.abs(menu.left - box.left)).toBeLessThanOrEqual(1)
    expect(Math.abs(menu.width - box.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(menu.bottom - (box.top - 4))).toBeLessThanOrEqual(1)
  }
  await insertFirstCandidate(editor)
})
