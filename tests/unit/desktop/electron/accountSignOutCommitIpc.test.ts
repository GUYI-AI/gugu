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

async function register(commitSignOut: ((owner: string) => Promise<void>) | null, signedIn = 'account-a') {
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, mainRendererDocument: 1, deviceRuntimeHost: null },
    identityMigrationPause: {} as never, accountId: () => signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear: async () => {} }, commitSignOut,
    desktopFiles: { forgetAccount: async () => {} }, getLocalDeviceSelfSnapshot: async () => null,
  })
  return handlers.get('account-sign-out:commit')!
}

it('decides the sign-out of the account signed in here, and says so', async () => {
  const commit = vi.fn(async () => {})
  await expect((await register(commit))(own, 'account-a')).resolves.toBe(true)
  expect(commit).toHaveBeenCalledWith('account-a')
})

it('refuses another account, a failed decision, and another sender, deciding nothing', async () => {
  const commit = vi.fn(async () => {})
  const handle = await register(commit)
  await expect(handle(own, 'account-b')).rejects.toThrow('not the one signed in here')
  await expect(handle({ sender: {}, senderFrame: {} }, 'account-a')).rejects.toThrow()
  expect(commit).not.toHaveBeenCalled()
  const failing = await register(async () => { throw new Error('sign-out record not written') })
  await expect(failing(own, 'account-a')).rejects.toThrow('sign-out record not written')
})

it('has nothing to decide when the accounts run in this process', async () => {
  await expect((await register(null))(own, 'account-a')).resolves.toBe(false)
})
