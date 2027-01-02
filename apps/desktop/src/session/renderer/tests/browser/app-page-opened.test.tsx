import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { edition } from '@gugu/edition/renderer'
import { useNoteAppOpened } from '@/components/appSlot/useNoteAppOpened'
import { reportProductEvent } from '@/lib/diagnostics/productEvents'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { AppViewLayer } from '@renderer/features/apps/app-view-layer'
import { appViewStore } from '@renderer/features/apps/app-view-store'
import type { ExtensionManifest } from '@shared/extensions/manifest'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { appPageBridge } from '../../../../../../../tests/support/appPageBridge'

// App pages are kept while the person is elsewhere, so an edition has to hear of every time one comes before them again,
// not only of the first time its page was built.
const manifest = vi.hoisted(() => ({ id: 'win', name: 'Win', defaultLocale: 'en', apiVersion: 1 }))
vi.mock('@/components/preview/file-content-zoom', async original => ({ ...(await original<object>()), bindAppPageZoom: () => () => {} }))
vi.mock('@/store/theme', async original => ({ ...(await original<object>()), useTheme: () => ({ theme: 'light' }) }))
vi.mock('@renderer/features/apps/installed-apps', async original => {
  const installed = { state: 'value', value: { residentTabContributions: [{ kind: 'win.main', extensionId: 'win', hostSettings: false }], manifestFor: () => manifest } }
  return { ...(await original<object>()), useInstalledApps: () => installed, peekInstalledAppsTracked: () => installed.value }
})

let harness: ReturnType<typeof createReactHarness>, slot: HTMLElement
vi.mock('@/lib/diagnostics/productEvents', async original => ({ ...await original<object>(), reportProductEvent: vi.fn() }))
const opened = vi.fn()
const sent = vi.mocked(reportProductEvent)
afterEach(() => {
  harness?.cleanup()
  act(() => appViewStore.forgetOpened('win.main'))
  slot?.remove()
  delete edition.shell.noteUse
  opened.mockReset()
  sent.mockReset()
  vi.unstubAllGlobals()
})

it('reports only a shown official page and never a local copy with the same id', async () => {
  harness = createReactHarness()
  const app = { ...manifest, id: 'office', name: 'private' } as ExtensionManifest
  function Page({ origin, hidden }: { origin: string; hidden: boolean }) {
    useNoteAppOpened(app, 'en', origin, hidden)
    return null
  }
  const draw = (origin: string, hidden = false) => harness.render(<Page origin={origin} hidden={hidden} />)
  await draw('folder')
  await draw('market', true)
  expect(sent).not.toHaveBeenCalled()
  await draw('market')
  await draw('market')
  expect(sent.mock.calls).toEqual([[{ event: 'official_app_opened', app: 'office' }]])
})

it('a retained page says the App was opened each time a slot claims it again', async () => {
  edition.shell.noteUse = opened
  vi.stubGlobal('electronAPI', { eventOn: () => () => {}, invoke: async (channel: string) => {
    if (channel === 'extensions.activate') return { success: true, data: { partition: 'win', entryUrl: 'about:blank' } }
    if (channel === 'extensions.bindSurface' || channel === 'extensions.reportLayout' || channel === 'log:write') return { success: true }
    const page = appPageBridge(channel)
    if (page) return page.answer
    throw new Error(`Unexpected bridge call: ${channel}`)
  } })
  slot = document.createElement('div')
  slot.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:200px'
  document.body.append(slot)
  harness = createReactHarness()
  await harness.render(<AppViewLayer />)
  const claim = () => appViewStore.claim('win.main', { chatId: 'chat', tabId: 'tab', element: slot })

  let token = 0
  act(() => { token = claim() })
  await until('the page is built', () => !!harness.container.querySelector('[data-app-page]'))
  const guest = harness.container.querySelector<HTMLElement>('[data-app-page]')!
  Object.assign(guest, { getWebContentsId: () => 777 })
  act(() => guest.dispatchEvent(new Event('dom-ready')))
  await until('the page is bound', () => appViewStore.surfaceFor(token) !== null)
  expect(opened.mock.calls).toEqual([[{ kind: 'app', id: 'win', name: 'Win' }]])

  // A slot that claims again in the same commit (its view state changed) has not left the screen.
  act(() => { appViewStore.release('win.main', token); token = claim() })
  expect(opened).toHaveBeenCalledTimes(1)

  // Gone to another tab, and back: the same page, another opening.
  act(() => appViewStore.release('win.main', token))
  expect(harness.container.querySelector('[data-app-page]')).toBe(guest)
  act(() => { token = claim() })
  expect(opened).toHaveBeenCalledTimes(2)
})

it('says an opening again after its surface was hidden or its frame was kept under another page', async () => {
  edition.shell.noteUse = opened
  harness = createReactHarness()
  function Place({ hidden, known }: { hidden: boolean; known: boolean }) {
    useNoteAppOpened(known ? manifest as ExtensionManifest : undefined, 'en', undefined, hidden)
    return null
  }
  const draw = (shown: boolean, hidden = false, known = true) =>
    harness.render(<SurfaceShownContext.Provider value={shown}><Place hidden={hidden} known={known} /></SurfaceShownContext.Provider>)

  await draw(false)
  expect(opened).toHaveBeenCalledTimes(0)
  await draw(true)
  await draw(true)
  expect(opened).toHaveBeenCalledTimes(1)
  // The installed list being read again is not the person leaving.
  await draw(true, false, false)
  await draw(true)
  expect(opened).toHaveBeenCalledTimes(1)
  await draw(false)
  await draw(true)
  expect(opened).toHaveBeenCalledTimes(2)
  await draw(true, true)
  await draw(true)
  expect(opened).toHaveBeenCalledTimes(3)
})
