// The window's sign-out is decided in main first (account-session-ipc.ts `account-sign-out:commit`): for the account
// signed in here only. The decision is the account's leave (its sign-out recorded); after it the clear removes the
// window's sign-in and mirror, and one that fails is cleanup still owed, never a sign-out undone.
import { beforeEach, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
const listeners = new Map<string, () => void>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), on: (channel: string, fn: never) => listeners.set(channel, fn) } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({}) }))

const webContents = { mainFrame: {} }
const window = { isDestroyed: () => false, webContents }
const own = { sender: webContents, senderFrame: webContents.mainFrame }
beforeEach(() => handlers.clear())

type Leave = (next: null) => Promise<void>
async function register(leave: Leave | null, clear: (reason: unknown) => Promise<void> = async () => {}, signedIn = 'account-a', deviceNotices = () => null as { notifyScheduledTasksChanged(): void } | null) {
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const forgetAccount = vi.fn(async () => {})
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never },
    deviceNotices,
    accountId: () => signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear }, accountProcesses: leave && { leave, pageSignIn: async () => ({ accessToken: 'a', refreshToken: 'r' }) }, pageSignIns: null,
    desktopFiles: { forgetAccount }, getLocalDeviceSelfSnapshot: async () => null,
    serverMode: false, handleShellChannel: () => {},
  })
  return { handle: handlers.get('account-sign-out:commit')!, forgetAccount }
}

it('decides the sign-out of the account signed in here by its leave, then clears the window\'s sign-in', async () => {
  const order: string[] = []
  const leave = vi.fn(async () => { order.push('leave') })
  const clear = vi.fn(async () => { order.push('clear') })
  const { handle, forgetAccount } = await register(leave, clear)
  await expect(handle(own, 'account-a')).resolves.toEqual({ cleanupFailed: null })
  expect(order).toEqual(['leave', 'clear'])
  expect(leave).toHaveBeenCalledExactlyOnceWith(null)
  expect(clear).toHaveBeenCalledExactlyOnceWith('signed-out')
  expect(forgetAccount).toHaveBeenCalledWith('account-a')
})

// Review (round 7): a mirror that cannot be removed (EACCES) after the decision does not undo it.
it('answers a mirror not removed after the decision as cleanup still owed', async () => {
  const { handle } = await register(async () => {}, async () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) })
  await expect(handle(own, 'account-a')).resolves.toEqual({ cleanupFailed: expect.stringContaining('EACCES') })
})

it('refuses another account, a failed decision, and another sender, clearing nothing', async () => {
  const clear = vi.fn(async () => {})
  const { handle } = await register(async () => {}, clear)
  await expect(handle(own, 'account-b')).rejects.toThrow('not the one signed in here')
  await expect(handle({ sender: {}, senderFrame: {} }, 'account-a')).rejects.toThrow()
  const failing = await register(async () => { throw new Error('sign-out record not written') }, clear)
  await expect(failing.handle(own, 'account-a')).rejects.toThrow('sign-out record not written')
  expect(clear).not.toHaveBeenCalled()
})

// The window without account processes has no way here (its preload offers none): asked anyway, it refuses.
it('refuses when the accounts run in this process', async () => {
  const clear = vi.fn(async () => {})
  await expect((await register(null, clear)).handle(own, 'account-a')).rejects.toThrow('not decided ahead')
  expect(clear).not.toHaveBeenCalled()
})

// The window may run no device runtime of its own (accounts in their own processes): what it is told goes on.
it('passes the page\'s scheduled-task change to whatever runs the tasks', async () => {
  const notifyScheduledTasksChanged = vi.fn()
  await register(null, async () => {}, 'account-a', () => ({ notifyScheduledTasksChanged }))
  listeners.get('device-runtime:scheduled-tasks-changed')!()
  expect(notifyScheduledTasksChanged).toHaveBeenCalledOnce()
})
