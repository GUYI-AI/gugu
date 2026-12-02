// @vitest-environment jsdom
import { act, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { Reading } from '@/lib/replica'
import { useAppDetailRequest } from '@renderer/features/apps/use-app-detail-request'
import { LOCAL_EXTENSIONS_HOST } from '@renderer/features/extensions/extensions-host'
import type { InstalledApps } from '@renderer/features/extensions/installed-extensions'
import type { MarketListItem } from '@shared/extensions/market'
import { EXTENSION_API_VERSION, parseExtensionManifest } from '@shared/extensions/manifest'
import { readValue } from '../../../support/appSettingsDouble'

type Request = Parameters<typeof useAppDetailRequest>[0]
type InstalledReading = Reading<Pick<InstalledApps, 'manifests' | 'variants'>>

const io = vi.hoisted(() => ({
  inventory: vi.fn<(hostKey: string) => InstalledReading>(),
  devices: vi.fn<() => Pick<Device, 'device_id' | 'is_current_device'>[]>(),
  fetch: vi.fn<(hostKey: string, extensionId: string) => Promise<MarketListItem | null>>(),
  onPage: vi.fn<Request['onPage']>(),
  onSubject: vi.fn<Request['onSubject']>(),
  hasSubject: vi.fn<Request['hasSubject']>(),
  toast: vi.fn(),
  scroll: vi.fn(),
  variantScroll: vi.fn(),
}))

vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: {} } }))
vi.mock('@renderer/features/extensions/installed-extensions', () => ({ useInstalledApps: io.inventory }))
vi.mock('@renderer/features/extensions/market-replicas', () => ({ marketEntry: { fetch: io.fetch } }))
vi.mock('@/store/devicesCache', () => ({ readCachedDevices: io.devices }))
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: io.toast }))

const manifest = {
  id: 'notes', name: 'Notes', version: '1.0.0',
  apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', entry: 'index.html',
  contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
}
const installed = parseExtensionManifest(manifest)
const marketManifest = parseExtensionManifest({ ...manifest, id: 'market-notes' })
const marketItem = {
  manifest: marketManifest,
  ref: { extensionId: marketManifest.id, version: marketManifest.version },
  cloud: {
    version: marketManifest.version, bundleSha256: '0'.repeat(64), bundleBytes: 123,
    apiVersion: EXTENSION_API_VERSION, minAppVersion: '0.0.0', releaseNotes: '',
    publishedAt: '2026-01-01T00:00:00Z', firstPublishedAt: '2026-01-01T00:00:00Z',
    iconUrl: null, deprecated: null, compat: null, newerNeedsApp: null,
    source: { repo: 'test/notes', path: '.', commit: 'fixture' }, featured: false, firstRun: false,
  },
} satisfies MarketListItem

let root: Root
let rootRef: RefObject<HTMLDivElement | null>

function Harness({ request }: { request: Request }) {
  useAppDetailRequest(request)
  return null
}

async function render(page: Request['page'], overrides: Partial<Request> = {}) {
  const request: Request = {
    page, ready: true, host: LOCAL_EXTENSIONS_HOST, rootRef,
    hasSubject: io.hasSubject, onPage: io.onPage, onSubject: io.onSubject,
    ...overrides,
  }
  await act(async () => { root.render(<Harness request={request} />) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.inventory.mockReturnValue(readValue({ manifests: [installed], variants: {} }))
  io.devices.mockReturnValue([])
  io.hasSubject.mockReturnValue(false)
  const appPage = Object.assign(document.createElement('div'), { scrollIntoView: io.scroll })
  const variant = Object.assign(document.createElement('div'), { scrollIntoView: io.variantScroll })
  variant.dataset.testid = 'app-variant-stable'
  appPage.appendChild(variant)
  rootRef = { current: appPage }
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.unstubAllGlobals()
})

describe('useAppDetailRequest', () => {
  it('waits for inventory and scrolls to the top of the installed App when the link settles', async () => {
    io.inventory.mockReturnValueOnce({ state: 'unknown' })
    io.devices.mockReturnValue([{ device_id: 'local-device', is_current_device: true }])
    await render({ extensionId: 'notes' }, { deviceId: 'local-device' })
    expect(io.onPage).not.toHaveBeenCalled()

    await render({ extensionId: 'notes' }, { deviceId: 'local-device' })
    expect(io.onPage).toHaveBeenCalledExactlyOnceWith('manage')
    expect(io.scroll).toHaveBeenCalledExactlyOnceWith({ block: 'start' })
    expect(io.fetch).not.toHaveBeenCalled()
  })

  it('refuses a link naming a different host before requesting its market entry', async () => {
    await render({ extensionId: 'market-notes' }, { deviceId: 'other-device' })
    expect(io.fetch).not.toHaveBeenCalled()
    expect(io.onPage).not.toHaveBeenCalled()
    expect(io.toast).toHaveBeenCalledExactlyOnceWith({
      title: 'The App link names another device; reopen the link or reconnect that device.',
      variant: 'destructive',
    })
  })

  it('projects a market subject and drops the reply for a page the user left', async () => {
    const abandoned = Promise.withResolvers<MarketListItem | null>()
    io.fetch.mockReturnValueOnce(abandoned.promise).mockResolvedValueOnce(marketItem)
    await render({ extensionId: 'closed' })
    await render({ extensionId: 'market-notes' })
    expect(io.fetch.mock.calls).toEqual([['local', 'closed'], ['local', 'market-notes']])
    expect(io.onSubject).toHaveBeenCalledExactlyOnceWith({
      manifest: marketItem.manifest, cloud: marketItem.cloud, installRef: marketItem.ref,
    })
    expect(io.onPage).toHaveBeenCalledExactlyOnceWith('market')

    await act(async () => { abandoned.resolve(null) })
    expect(io.onSubject).toHaveBeenCalledTimes(1)
    expect(io.toast).not.toHaveBeenCalled()
  })

  it('keeps settled pages and centers a managed variant without fetching the market', async () => {
    io.hasSubject.mockReturnValue(true)
    await render({ extensionId: 'market-notes', page: 'market' })
    expect(io.fetch).not.toHaveBeenCalled()

    await render({ extensionId: 'notes', page: 'manage', variant: 'stable' })
    expect(io.variantScroll).toHaveBeenCalledExactlyOnceWith({ block: 'center' })
    expect(io.onPage).not.toHaveBeenCalled()
    expect(io.fetch).not.toHaveBeenCalled()
  })
})
