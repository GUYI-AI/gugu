// @@@kept-server: the switcher lists the accounts kept for other servers, and moving to one starts the app again there.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), on: () => {} } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({}) }))
const host = vi.hoisted(() => ({ others: [] as { server: { url: string; anonKey: string } | null; directory: string }[], moveToServer: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/own-server-host', () => ({
  otherServers: () => host.others, moveToServer: host.moveToServer, takeArrivingAccount: () => null,
}))

const webContents = { mainFrame: {} }
const window = { isDestroyed: () => false, webContents }
const own = { sender: webContents, senderFrame: webContents.mainFrame }
const HERE = '5daf70b9-a0c9-462e-9af4-708b880cd2be', THERE = '3a284cba-d8f4-4170-8b72-7272acdd899e'
const SERVER = { url: 'https://gugu.example.test', anonKey: 'anon' }
const signIn = (accountId: string) => ({ accountId, email: `${accountId.slice(0, 4)}@example.com`, accessToken: `access-${accountId}`, refreshToken: `refresh-${accountId}` })

const made: string[] = []
const directory = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'across-servers-')); made.push(dir); return dir }
beforeEach(() => { handlers.clear(); host.moveToServer.mockClear() })
afterEach(() => { made.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })) })

async function register(mayLeaveAccount = async () => true) {
  const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const here = createPageSignIns(directory()), thereAt = directory()
  here.keep(signIn(HERE))
  createPageSignIns(thereAt).keep(signIn(THERE))
  host.others = [{ server: SERVER, directory: thereAt }]
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, deviceRuntimeHost: null },
    accountId: () => HERE,
    humanAuthSessionIpc: { write: async () => {}, clear: async () => {} }, pageSignIns: here, mayLeaveAccount,
    terminalsStopped: async () => true, terminalsGivenTimeToStop: async () => {},
    accountProcesses: { leave: async () => {} },
    desktopFiles: { forgetAccount: async () => {} }, getLocalDeviceSelfSnapshot: async () => null,
    serverMode: false, handleShellChannel: () => {},
  })
  return (channel: string, ...args: unknown[]) => handlers.get(channel)!(own, ...args)
}

describe('accounts on other servers', () => {
  it('are listed with their server, beside this server\'s own', async () => {
    const call = await register()
    const rows = await call('page-sign-ins:list') as { accountId: string; server?: string }[]
    expect(rows.map(row => [row.accountId, row.server])).toEqual([[HERE, undefined], [THERE, SERVER.url]])
  })

  it('are moved to after the account shown here is left', async () => {
    const call = await register()
    await call('page-sign-ins:move', THERE, SERVER.url)
    expect(host.moveToServer).toHaveBeenCalledExactlyOnceWith(SERVER, THERE)
  })

  it('are not moved to when the person stays', async () => {
    const call = await register(async () => false)
    await call('page-sign-ins:move', THERE, SERVER.url)
    expect(host.moveToServer).not.toHaveBeenCalled()
  })

  it('are refused when that server keeps no such account', async () => {
    const call = await register()
    await expect(call('page-sign-ins:move', HERE, SERVER.url)).rejects.toThrow('not kept on that server')
    expect(host.moveToServer).not.toHaveBeenCalled()
  })
})
