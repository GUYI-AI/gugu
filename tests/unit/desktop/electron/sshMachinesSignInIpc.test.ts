import { expect, it, vi } from 'vitest'
import { registerSshMachinesIpc } from '../../../../apps/desktop/electron/server/ssh-machines'
import { sshSignInState } from '../../../../apps/desktop/electron/server/ssh-sign-in-state'
import { SERVER_SSH_MACHINES_CHANNELS } from '../../../../apps/desktop/shared/server-ssh-machines'

vi.mock('../../../../apps/desktop/electron/server/ssh-sign-in-state', () => ({
  sshSignInState: vi.fn(),
}))

it('queries the same SSH device again after switching accounts', async () => {
  const machine = { deviceId: 'test-machine', destination: 'test@example.invalid', display: 'Test machine', addedAt: '2026-01-01' }
  const list = vi.fn(() => [{ ...machine, ownerUserId: 'owner-a' }])
  const currentUserId = vi.fn(async () => 'owner-a')
  const handle = vi.fn<Electron.IpcMain['handle']>()
  vi.mocked(sshSignInState).mockImplementation(async ({ userId }) => ({
    state: userId === 'owner-a' ? 'signedIn' : 'signedOut',
  }))
  registerSshMachinesIpc({
    ipcMain: { handle } as unknown as Electron.IpcMain,
    getWindow: () => null,
    store: { list, remember: vi.fn(), forget: vi.fn(), onChange: vi.fn(() => vi.fn()) },
    currentUserId,
  })
  const [, listener] = handle.mock.calls.find(([channel]) => channel === SERVER_SSH_MACHINES_CHANNELS.signInState)!
  const query = () => listener({} as Electron.IpcMainInvokeEvent, machine.deviceId)

  await expect(query()).resolves.toEqual({ state: 'signedIn' })
  await expect(query()).resolves.toEqual({ state: 'signedIn' })
  expect(sshSignInState).toHaveBeenCalledTimes(1)

  currentUserId.mockResolvedValue('owner-b')
  list.mockReturnValue([{ ...machine, ownerUserId: 'owner-b' }])
  await expect(query()).resolves.toEqual({ state: 'signedOut' })
  expect(sshSignInState).toHaveBeenCalledTimes(2)
  expect(sshSignInState).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'owner-b' }))
})
