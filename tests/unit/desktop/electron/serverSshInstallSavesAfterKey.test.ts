import { describe, expect, it, vi } from 'vitest'
import { registerServerSshInstallIpc } from '../../../../apps/desktop/electron/server/ssh-install/ipc'
import { runSshInstall } from '../../../../apps/desktop/electron/server/ssh-install/runner'
import { SERVER_SSH_INSTALL_CHANNELS } from '../../../../apps/desktop/shared/server-ssh-install'

const handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: (event: unknown, request: unknown) => unknown) => handlers.set(channel, handler) } }))
vi.mock('../../../../apps/desktop/electron/server/ssh-install/runner', async (original) => ({
  ...(await original<object>()),
  runSshInstall: vi.fn(),
}))
// The person ticked "no password next time" while answering the password question.
vi.mock('../../../../apps/desktop/electron/server/ssh-prompts', () => ({
  createSshPromptBroker: () => {
    let request: { password: string } | null = { password: 'pw' }
    return { cancelAll: () => undefined, takeKeyRequest: () => { const taken = request; request = null; return taken } }
  },
  openAskpassWorkspace: async () => ({ dir: '/nowhere', env: {}, close: async () => undefined }),
  workspaceControlPath: () => null,
}))

type Deps = Parameters<typeof runSshInstall>[2]

// The window opens a device link as soon as the machine is saved, so it must not be saved before the key works.
describe('adding a machine with "no password next time"', () => {
  it.each([
    ['a machine signed in by this run', false],
    ['a machine already signed in to this account', true],
  ])('saves %s once, after the key is in place', async (_name, alreadySignedIn) => {
    vi.mocked(runSshInstall).mockImplementation(async (_target, run, deps: Deps) => {
      if (alreadySignedIn) await deps.rememberExistingDevice!('device-a', 'user-a')
      run.update((draft) => {
        draft.result = { userId: 'user-a', deviceId: 'device-a', email: null, others: [], hostname: 'box', alreadySignedIn }
        draft.finished = true
      })
      return run.snapshot()
    })
    const key = Promise.withResolvers<{ status: 'installed'; keyPath: string }>()
    const installKey = vi.fn(() => key.promise)
    const rememberMachine = vi.fn()
    registerServerSshInstallIpc({
      getWindow: () => null,
      getAuth: async () => ({ userId: 'user-a', accessToken: 'token' }),
      channel: 'stable',
      rememberMachine,
      keyDir: '/keys',
      installKey,
    })

    await handlers.get(SERVER_SSH_INSTALL_CHANNELS.start)!(null, { target: 'user@box' })
    await vi.waitFor(() => expect(installKey).toHaveBeenCalled())
    expect(rememberMachine).not.toHaveBeenCalled()

    key.resolve({ status: 'installed', keyPath: '/keys/id_gugu' })
    await vi.waitFor(() => expect(rememberMachine).toHaveBeenCalled())
    expect(rememberMachine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      deviceId: 'device-a', options: expect.arrayContaining([expect.stringContaining('/keys/id_gugu')]),
    }))
  })
})
