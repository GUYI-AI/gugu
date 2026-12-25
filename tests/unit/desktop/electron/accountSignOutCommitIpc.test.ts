// The window's sign-out is decided in main first (account-session-ipc.ts `account-sign-out:commit`): for the account
// signed in here only. The decision is the account's leave (its sign-out recorded); after it the clear removes the
// window's sign-in and mirror, and one that fails is cleanup still owed, never a sign-out undone.
import { beforeEach, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), on: () => {} } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({}) }))

const webContents = { mainFrame: {} }
const window = { isDestroyed: () => false, webContents }
const own = { sender: webContents, senderFrame: webContents.mainFrame }
beforeEach(() => handlers.clear())

type Leave = (next: null) => Promise<void>
async function register(leave: Leave | null, clear: (reason: unknown) => Promise<void> = async () => {}, signedIn = 'account-a', terminalsStopped = async () => true, terminalsGivenTimeToStop = async () => {}) {
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const forgetAccount = vi.fn(async () => {})
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, deviceRuntimeHost: null },
    accountId: () => signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear }, accountProcesses: leave && { leave, pageSignIn: async () => ({ accessToken: 'a', refreshToken: 'r' }) }, pageSignIns: null,
    terminalsStopped, terminalsGivenTimeToStop, mayLeaveAccount: async () => true,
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

it('keeps the account signed in while one of its terminals would not stop', async () => {
  const leave = vi.fn(async () => {})
  const clear = vi.fn(async () => {})
  const { handle } = await register(leave, clear, 'account-a', async () => false)
  await expect(handle(own, 'account-a')).rejects.toThrow()
  expect(leave).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
})

// Nothing is asked or refused for a sign-in that is gone: its terminals get their time first, then the window's sign-in goes.
it('clears a lost sign-in after its terminals had time to stop, whether or not they did', async () => {
  const order: string[] = []
  const refused = vi.fn(async () => false)
  await register(async () => {}, async (reason) => { order.push(`clear:${String(reason)}`) }, 'account-a', refused, async () => { order.push('terminals') })
  await handlers.get('human-auth-session:clear')!(own, 'lost')
  expect(order).toEqual(['terminals', 'clear:lost'])
  expect(refused).not.toHaveBeenCalled()
})

// The window without account processes has no way here (its preload offers none): asked anyway, it refuses.
it('refuses when the accounts run in this process', async () => {
  const clear = vi.fn(async () => {})
  await expect((await register(null, clear)).handle(own, 'account-a')).rejects.toThrow('not decided ahead')
  expect(clear).not.toHaveBeenCalled()
})
