import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExtensionViewLayer } from '@renderer/features/extensions/extension-view-layer'
import { extensionViewStore } from '@renderer/features/extensions/extension-view-store'
import { setAuxLayer } from '@renderer/app/aux-layers'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

// An App page is drawn in the window of the slot that claims it (extension-view-layer @@@page-window). A pop-out is another
// document of this renderer (here an iframe's); a page placed in the main window's layer at that slot's box would be drawn
// over the main window, the pop-out showing an empty tab.
vi.mock('@/components/preview/file-content-zoom', async original => ({ ...(await original<object>()), bindAppPageZoom: () => () => {} }))
vi.mock('@/store/theme', async original => ({ ...(await original<object>()), useTheme: () => ({ theme: 'light' }) }))
vi.mock('@renderer/features/extensions/installed-extensions', async original => {
  const installed = { state: 'value', value: { residentTabContributions: [{ kind: 'win.main', extensionId: 'win', hostSettings: false }], manifestFor: () => undefined } }
  return { ...(await original<object>()), useInstalledApps: () => installed, peekInstalledAppsTracked: () => installed.value }
})

let harness: ReturnType<typeof createReactHarness>, frame: HTMLIFrameElement
afterEach(() => {
  harness?.cleanup()
  act(() => extensionViewStore.forgetOpened('win.main'))
  frame?.remove()
  vi.unstubAllGlobals()
})

it('a page claimed from a pop-out is drawn in that window, stays there while released, and comes back when it closes', async () => {
  vi.stubGlobal('electronAPI', { eventOn: () => () => {}, invoke: async (channel: string) => {
    if (channel === 'extensions.activate') return { success: true, data: { partition: 'win', entryUrl: 'about:blank' } }
    if (channel === 'extensions.bindSurface' || channel === 'extensions.reportLayout' || channel === 'log:write') return { success: true }
    throw new Error(`Unexpected bridge call: ${channel}`)
  } })
  frame = document.createElement('iframe')
  Object.assign(frame.style, { position: 'fixed', left: '0', top: '0', width: '600px', height: '400px' })
  document.body.append(frame)
  const doc = frame.contentDocument!
  const pages = doc.createElement('div'), layer = doc.createElement('div'), slot = doc.createElement('div')
  pages.style.cssText = 'position:absolute;inset:0'
  slot.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:200px'
  doc.body.append(slot, pages, layer)
  let closeWindow = () => {}
  act(() => { closeWindow = setAuxLayer(doc, layer, pages) })

  harness = createReactHarness()
  await harness.render(<ExtensionViewLayer />)
  const mainLayer = harness.container.querySelector<HTMLElement>('[data-slot="extension-view-layer"]')!
  let token = 0
  act(() => { token = extensionViewStore.claim('win.main', { chatId: 'chat', tabId: 'tab', element: slot }) })
  await until('the page is built in the pop-out', () => !!pages.querySelector('webview'))
  const guest = pages.querySelector('webview')!
  expect(mainLayer.querySelector('webview'), 'nothing drawn over the main window').toBeNull()
  // Bound once (a page never bound is not kept while nobody looks).
  Object.assign(guest, { getWebContentsId: () => 777 })
  act(() => guest.dispatchEvent(new Event('dom-ready')))
  await until('the page is bound', () => extensionViewStore.surfaceFor(token) !== null)

  // Another tab in that window: the slot lets go; the page stays there, not rebuilt.
  act(() => extensionViewStore.release('win.main', token))
  expect(pages.querySelector('webview')).toBe(guest)

  // The window closes: the page comes back to the main window's layer.
  act(() => closeWindow())
  await until('the page is back in the main window', () => !!mainLayer.querySelector('webview'))
  expect(pages.querySelector('webview')).toBeNull()
})
