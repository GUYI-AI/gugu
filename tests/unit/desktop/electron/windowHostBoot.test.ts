import { connect } from 'node:net'
import { join } from 'node:path'
/**
 * Accounts in their own processes: the window boots no session host and answers only the requests the routing table
 * gives it (account-process-routes.ts) — picking a folder among them — while the account's own requests get no handler
 * here, so a page that sent one to the window would fail on the spot instead of reading data the window does not hold.
 */
import { describe, expect, it, vi } from 'vitest'

const setupPreviewProtocol = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/session/main/core/files/preview-protocol', () => ({ setupPreviewProtocol }))
const page = vi.hoisted(() => ({
  register: vi.fn(), relay: vi.fn(), unbind: vi.fn(), release: vi.fn(), ids: new Set<string>(),
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/apps/app-bridge', () => ({
  registerAppBridge: page.register, unbindAppSurfaces: page.unbind,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/apps/app-bridge-relay', () => ({ installAppBridgeRelay: page.relay }))
vi.mock('../../../../apps/desktop/electron/session/main/core/apps/app-session', () => ({ releaseAppSession: page.release }))
vi.mock('../../../../apps/desktop/electron/session/main/core/app-pages/partitions', () => ({ configuredAppIds: () => page.ids }))
vi.mock('../../../../apps/desktop/electron/session/main/core/apps/apps-service', () => ({
  AppsService: class { constructor(readonly root: string) {} },
}))

const handled = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const pickFolder = vi.fn(async () => '/picked/folder')
const listApps = vi.fn()

vi.mock('electron', () => ({
  app: { getPath: () => '/window' },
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

const state = await import('../../../../apps/desktop/electron/session/main/core/apps/app-window-state')
const { appsRoot, appsService } = await import('../../../../apps/desktop/electron/session/main/core/apps/apps-root')
const { bootWindowHost, windowRouter, setWindowAppAccount } = await import('../../../../apps/desktop/electron/session/main/window-host-boot')
const { NAMESPACE_ROUTES, windowChannels } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/account-process-routes')
const { setDirectTerminalResolver } = await import('../../../../apps/desktop/electron/session/main/core/pty/direct-terminal/controller')
const { remotePortsController } = await import('../../../../apps/desktop/electron/session/main/core/pty/direct-terminal/port-forward-controller')

const ipcMain = {
  handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handled.set(channel, handler) },
  removeHandler: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}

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
    expect(handled.has('extensions.activate')).toBe(false)
    expect(page.register).toHaveBeenCalledOnce()
    expect(page.relay).toHaveBeenCalledOnce()
    expect(handled.has('app.getSessionHomeDir')).toBe(false)
    expect(handled.has('viewState.restoreNavigation')).toBe(false)
  })

  it('drops old page bindings and grants only when the account changes', () => {
    setWindowAppAccount('first')
    const previous = appsService()
    const first = state.windowApps
    first.chatsDrawnIn.set('group', { chat: null })
    first.chatsBeingRead.set('group', Promise.resolve())
    first.icons.set('shared', 'first-icon')
    first.appViewAgentIds.set('session', 'agent')
    expect(appsRoot()).toBe(join('/window', 'accounts', 'first', 'apps'))
    page.ids.add('workspace')
    setWindowAppAccount('first')
    expect(appsService()).toBe(previous)
    expect(state.windowApps).toBe(first)
    expect(page.release).not.toHaveBeenCalled()
    setWindowAppAccount('second')
    expect(page.unbind).toHaveBeenCalledWith('workspace')
    expect(page.release).toHaveBeenCalledWith('workspace')
    expect(appsService()).not.toBe(previous)
    expect(() => first.check()).toThrow('account')
    expect(state.windowApps.chatsDrawnIn.size).toBe(0)
    expect(state.windowApps.chatsBeingRead.size).toBe(0)
    expect(state.windowApps.icons.size).toBe(0)
    expect(state.windowApps.appViewAgentIds.size).toBe(0)
    const second = state.windowApps
    expect(appsRoot()).toBe(join('/window', 'accounts', 'second', 'apps'))
    setWindowAppAccount(null)
    expect(() => second.check()).toThrow('account')
    expect(page.unbind).toHaveBeenCalledTimes(2)
    expect(page.release).toHaveBeenCalledTimes(2)
    expect(() => appsService()).toThrow('No account')
    page.ids.clear()
  })

  it('closes open port forwards when another account is shown, and only then', async () => {
    const forward = { deviceId: 'computer', sessionId: 'session', remotePort: 47311, holder: 'tab' }
    const answers = (port: number) => new Promise<boolean>(done => {
      const socket = connect(port, '127.0.0.1', () => { socket.destroy(); done(true) }).once('error', () => done(false))
    })
    // Instead of ssh: a program that listens on the local port. Only the first account has this computer.
    let account = 'first'
    setDirectTerminalResolver(async ({ purpose }) => account !== 'first' || purpose?.kind !== 'forward' ? null : {
      command: process.execPath, args: ['-e', `require('net').createServer().listen(${purpose.localPort}, '127.0.0.1')`],
      label: 'computer', classifyExit: () => ({ reason: 'network' }),
    } as never)
    setWindowAppAccount(account)
    const opened = await remotePortsController.open(forward)
    if (!opened.success) throw new Error('not opened')
    const { localPort } = opened.data
    setWindowAppAccount(account)
    expect(await answers(localPort)).toBe(true)
    setWindowAppAccount(account = 'second')
    await vi.waitFor(async () => expect(await answers(localPort)).toBe(false))
    expect(await remotePortsController.open(forward)).toMatchObject({ success: false, error: { reason: 'not-direct' } })
    setDirectTerminalResolver(null)
    setWindowAppAccount(null)
  })

  it('refuses a window row that names no procedure of the session host', () => {
    expect(() => windowRouter({ app: {} }, ['app.openSelectDirectoryDialog'])).toThrow(/app\.openSelectDirectoryDialog names no procedure/)
  })
})
