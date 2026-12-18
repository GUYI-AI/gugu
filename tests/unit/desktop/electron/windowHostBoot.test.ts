/**
 * Accounts in their own processes: the window boots no session host and answers only the requests the routing table
 * gives it (account-process-routes.ts) — picking a folder among them — while the account's own requests get no handler
 * here, so a page that sent one to the window would fail on the spot instead of reading data the window does not hold.
 */
import { describe, expect, it, vi } from 'vitest'

const handled = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const pickFolder = vi.fn(async () => '/picked/folder')
const listApps = vi.fn()

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  MessageChannelMain: class {},
}))

vi.mock('../../../../apps/desktop/electron/session/main/rpc', async () => {
  const { NAMESPACE_ROUTES, windowChannels } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/account-process-routes')
  const router: Record<string, Record<string, unknown>> = {}
  for (const channel of windowChannels(NAMESPACE_ROUTES)) {
    const path = channel.split('.')
    let node: Record<string, unknown> = router
    for (const key of path.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>
    node[path.at(-1)!] = vi.fn()
  }
  router.app!.openSelectDirectoryDialog = pickFolder
  router.extensions!.list = listApps
  return { rpcRouter: router }
})

const { bootWindowHost, windowRouter } = await import('../../../../apps/desktop/electron/session/main/window-host-boot')
const { NAMESPACE_ROUTES, windowChannels } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/account-process-routes')

const ipcMain = {
  handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handled.set(channel, handler) },
  removeHandler: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}

describe('window host (accounts in their own processes)', () => {
  it('answers picking a folder and every other request the table gives the window, and none of the account\'s', async () => {
    bootWindowHost(ipcMain as never)
    expect([...handled.keys()].sort()).toEqual(windowChannels(NAMESPACE_ROUTES).sort())
    const sender = { id: 1, once: vi.fn(), on: vi.fn() }
    const options = { title: 'Add a folder', message: 'Pick one' }
    await expect(handled.get('app.openSelectDirectoryDialog')!({ sender }, options)).resolves.toBe('/picked/folder')
    expect(pickFolder).toHaveBeenCalledWith(options)
    expect(handled.has('extensions.list')).toBe(false)
    expect(handled.has('app.getSessionHomeDir')).toBe(false)
    expect(handled.has('viewState.restoreNavigation')).toBe(false)
  })

  it('refuses a window row that names no procedure of the session host', () => {
    expect(() => windowRouter({ app: {} }, ['app.openSelectDirectoryDialog'])).toThrow(/app\.openSelectDirectoryDialog names no procedure/)
  })
})
