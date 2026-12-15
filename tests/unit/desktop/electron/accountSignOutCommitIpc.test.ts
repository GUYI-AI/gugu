// The window's sign-out is decided in main first (account-session-ipc.ts `account-sign-out:commit`): for the account
// signed in here only, through the account processes' leave, and nothing to decide when accounts run in this process.
import { beforeEach, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), on: () => {} } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({}) }))

const webContents = { mainFrame: {} }
const window = { isDestroyed: () => false, webContents }
const own = { sender: webContents, senderFrame: webContents.mainFrame }
beforeEach(() => handlers.clear())

async function register(accountProcesses: boolean, clear: (reason: unknown) => Promise<void> = async () => {}, signedIn = 'account-a') {
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const forgetAccount = vi.fn(async () => {})
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, mainRendererDocument: 1, deviceRuntimeHost: null },
    identityMigrationPause: {} as never, accountId: () => signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear }, accountProcesses,
    desktopFiles: { forgetAccount }, getLocalDeviceSelfSnapshot: async () => null,
  })
  return { handle: handlers.get('account-sign-out:commit')!, forgetAccount }
}

// The decision is the same leave as a sign-out's clear (the account process host's leave, the mirror gone), done once.
it('decides the sign-out of the account signed in here as its clear, and says so', async () => {
  const clear = vi.fn(async () => {})
  const { handle, forgetAccount } = await register(true, clear)
  await expect(handle(own, 'account-a')).resolves.toBe(true)
  expect(clear).toHaveBeenCalledExactlyOnceWith('signed-out')
  expect(forgetAccount).toHaveBeenCalledWith('account-a')
})

it('refuses another account, a failed decision, and another sender, deciding nothing', async () => {
  const clear = vi.fn(async () => {})
  const { handle } = await register(true, clear)
  await expect(handle(own, 'account-b')).rejects.toThrow('not the one signed in here')
  await expect(handle({ sender: {}, senderFrame: {} }, 'account-a')).rejects.toThrow()
  expect(clear).not.toHaveBeenCalled()
  const failing = await register(true, async () => { throw new Error('sign-out record not written') })
  await expect(failing.handle(own, 'account-a')).rejects.toThrow('sign-out record not written')
})

it('has nothing to decide when the accounts run in this process', async () => {
  const clear = vi.fn(async () => {})
  await expect((await register(false, clear)).handle(own, 'account-a')).resolves.toBe(false)
  expect(clear).not.toHaveBeenCalled()
})
