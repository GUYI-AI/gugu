// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WidgetBubble } from '@/components/chat/WidgetBubble'
import type { Reading } from '@/lib/replica'

type Manifest = {
  version: string
  platforms?: readonly ('desktop' | 'phone')[]
  contributes: { tabs: readonly { name: string; widget?: { height: number } }[] }
}
type Installed = { manifestFor(id: string): Manifest | undefined; isEnabled(id: string): boolean; withheld(id: string): { label: string; message: string } | null }
const fixture = vi.hoisted(() => ({
  reading: { state: 'unknown' } as Reading<Installed>,
  readOriginal: vi.fn(() => undefined),
}))

vi.mock('react-i18next', async importOriginal => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/store/auth', async importOriginal => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({ user: null }),
}))
vi.mock('@/platform', async importOriginal => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'electron' } }
})
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: {} }))
vi.mock('@/components/chat/useMessageReference', () => ({ useWidgetOriginal: fixture.readOriginal }))
vi.mock('@/session/renderer/features/apps/installed-apps', async importOriginal => ({
  ...(await importOriginal<object>()),
  useInstalledApps: () => fixture.reading,
}))

const message = { id: 'widget', chat_id: 'chat', sender_user_id: 'agent' }
const widget = { v: 2, app: 'vote', view: 'main', text: 'Vote here' }
const manifest: Manifest = { version: '1.0.0', contributes: { tabs: [{ name: 'main', widget: { height: 200 } }] } }

let container: HTMLDivElement
let root: Root

async function renderWidget(content = JSON.stringify(widget)) {
  await act(async () => root.render(<WidgetBubble message={{ ...message, content }} />))
  return container.innerHTML
}

function installed(app: Manifest, enabled: boolean, withheld: Installed['withheld'] = () => null) {
  fixture.reading = { state: 'value', stale: false, error: null, value: { manifestFor: () => app, isEnabled: () => enabled, withheld } }
}

beforeEach(() => {
  fixture.reading = { state: 'unknown' }
  fixture.readOriginal.mockClear()
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('uses the generic message label for a malformed widget even while Apps are loading', async () => {
  expect(await renderWidget('not a widget')).toBe('<span>message.widget</span>')
  expect(fixture.readOriginal).not.toHaveBeenCalled()
})

it('keeps the message text during the installed Apps read and its failure', async () => {
  expect(await renderWidget()).toBe('<p>Vote here</p>')
  fixture.reading = { state: 'error', error: new Error('installed Apps unavailable') }
  expect(await renderWidget()).toContain('staleRead.failed')
  expect(await renderWidget()).toContain('<p>Vote here</p>')
  expect(fixture.readOriginal).not.toHaveBeenCalled()
})

it.each([
  ['disabled', manifest, false],
  ['platform', { ...manifest, platforms: ['phone'] }, false],
  ['view', { ...manifest, contributes: { tabs: [{ name: 'main' }] } }, true],
] satisfies readonly [string, Manifest, boolean][])('shows the %s reason before reading the original widget', async (reason, app, enabled) => {
  installed(app, enabled)
  expect(await renderWidget()).toContain(`message.widgetUnavailable.${reason}`)
  expect(fixture.readOriginal).not.toHaveBeenCalled()
})

it('says in the edition\'s words why a withheld App\'s widget is unavailable', async () => {
  installed(manifest, false, () => ({ label: 'Not offered', message: 'Vote is not offered here.' }))
  expect(await renderWidget()).toContain('Vote is not offered here.')
  expect(fixture.readOriginal).not.toHaveBeenCalled()
})

it('uses the installed view height unless the message supplies one', async () => {
  installed(manifest, true)
  await renderWidget()
  expect(container.querySelector<HTMLElement>('[data-widget-bubble] > div')?.style.height).toBe('200px')
  await renderWidget(JSON.stringify({ ...widget, height: 320 }))
  expect(container.querySelector<HTMLElement>('[data-widget-bubble] > div')?.style.height).toBe('320px')
  expect(fixture.readOriginal).toHaveBeenLastCalledWith(expect.objectContaining({ content: JSON.stringify({ ...widget, height: 320 }) }))
})
