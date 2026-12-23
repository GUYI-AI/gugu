/**
 * Accounts in their own processes: the window boots no session host and answers only the requests the routing table
 * gives it (account-process-routes.ts) — picking a folder among them — while the account's own requests get no handler
 * here, so a page that sent one to the window would fail on the spot instead of reading data the window does not hold.
 */
import { describe, expect, it, vi } from 'vitest'

const setupPreviewProtocol = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/session/main/core/files/preview-protocol', () => ({ setupPreviewProtocol }))

const handled = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const pickFolder = vi.fn(async () => '/picked/folder')
const listApps = vi.fn()

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  MessageChannelMain: class {},
}))

const BROWSER_HOST = '../../../../apps/desktop/electron/session/main/core/browser/desktop-browser-host'

vi.mock('../../../../apps/desktop/electron/session/main/rpc', async () => {
  const { NAMESPACE_ROUTES, windowChannels } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/account-process-routes')
  const { DESKTOP_BROWSER_PROCEDURES, withDesktopBrowser } = await import('../../../../apps/desktop/electron/session/main/core/browser/desktop-browser-host')
  const router: Record<string, Record<string, unknown>> = {}
  // As rpc.ts: the desktop's browser procedures are not in rpcRouter; the window's entry provides them.
  const desktopOnly = new Set(Object.keys(DESKTOP_BROWSER_PROCEDURES).map(name => `browser.${name}`))
  for (const channel of windowChannels(NAMESPACE_ROUTES).filter(channel => !desktopOnly.has(channel))) {
    const path = channel.split('.')
    let node: Record<string, unknown> = router
    for (const key of path.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>
    node[path.at(-1)!] = vi.fn()
  }
  router.app!.openSelectDirectoryDialog = pickFolder
  router.extensions!.list = listApps
  return { rpcRouter: router, hostRpcRouter: () => withDesktopBrowser(router as { browser: object }) }
})

const { bootWindowHost, windowRouter } = await import('../../../../apps/desktop/electron/session/main/window-host-boot')
const { NAMESPACE_ROUTES, windowChannels } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/account-process-routes')

const ipcMain = {
  handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handled.set(channel, handler) },
  removeHandler: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}

const separateBrowserData = vi.fn(() => ({ present: true }))
const { hostDesktopBrowser } = await import(BROWSER_HOST)
// What window-entry.ts does before main loads (desktop-browser-provider.ts), with a stand-in controller.
hostDesktopBrowser(async () => ({ browserDesktopController: { separateBrowserData } }) as never)

describe('window host (accounts in their own processes)', () => {
  it('answers picking a folder and every other request the table gives the window, and none of the account\'s', async () => {
    setupPreviewProtocol.mockClear()
    bootWindowHost(ipcMain as never)
    expect(setupPreviewProtocol).toHaveBeenCalledTimes(1)
    expect([...handled.keys()].sort()).toEqual(windowChannels(NAMESPACE_ROUTES).sort())
    const sender = { id: 1, once: vi.fn(), on: vi.fn() }
    const options = { title: 'Add a folder', message: 'Pick one' }
    await expect(handled.get('app.openSelectDirectoryDialog')!({ sender }, options)).resolves.toBe('/picked/folder')
    expect(pickFolder).toHaveBeenCalledWith(options)
    expect(handled.has('extensions.list')).toBe(false)
    expect(handled.has('app.openInMenu')).toBe(false)
    expect(handled.has('app.rememberOpenIn')).toBe(false)
    expect(handled.has('app.getSessionHomeDir')).toBe(false)
    expect(handled.has('viewState.restoreNavigation')).toBe(false)
  })

  it('answers the desktop\'s browser procedures the window entry provided (login import, data clearing, an earlier Chrome\'s files)', async () => {
    bootWindowHost(ipcMain as never)
    for (const channel of ['browser.separateBrowserData', 'browser.removeSeparateBrowserData', 'browser.defaultBrowser', 'browser.importDefaultBrowserCookies',
      'browser.importStatus', 'browser.cancelImport',
      'browser.clearData', 'browser.clearProfileStorage', 'browser.clearBrowsingData']) expect(handled.has(channel)).toBe(true)
    await expect(handled.get('browser.separateBrowserData')!({ sender: { id: 1, once: vi.fn(), on: vi.fn() } })).resolves.toEqual({ present: true })
    expect(separateBrowserData).toHaveBeenCalledOnce()
  })

  it('refuses a window row that names no procedure of the session host', () => {
    expect(() => windowRouter({ app: {} }, ['app.openSelectDirectoryDialog'])).toThrow(/app\.openSelectDirectoryDialog names no procedure/)
  })
})
