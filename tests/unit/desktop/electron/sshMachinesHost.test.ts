import { describe, expect, it, vi } from 'vitest'
import type { WindowDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { createPushedRuntimeAuthProvider, type PushedRuntimeAuth } from '../../../../apps/desktop/electron/runtime-auth-provider'
import type { SshMachine } from '../../../../apps/desktop/electron/server/ssh-machines'
import { installSshMachines } from '../../../../apps/desktop/electron/ssh-machines-host'

const io = vi.hoisted(() => ({ open: vi.fn(), savedOwner: vi.fn(() => 'owner-a') }))

vi.mock('electron', () => ({
  app: { whenReady: async () => {}, getPath: () => '/unused-ssh-test-profile', on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}))
vi.mock('@gugu/core', async (original) => ({
  ...await original<typeof import('@gugu/core')>(),
  readDeviceRuntimeOwner: io.savedOwner,
}))
vi.mock('@gugu/core/cloud/remoteTunnel', async (original) => ({
  ...await original<typeof import('@gugu/core/cloud/remoteTunnel')>(),
  REMOTE_TUNNEL_OPEN: false,
}))
vi.mock('../../../../apps/desktop/electron/server/ssh-machines', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/electron/server/ssh-machines')>(),
  configureSshControlScope: vi.fn(),
  closeSshMasters: vi.fn(),
  registerSshMachinesIpc: vi.fn(),
  createMachineKeyInstaller: vi.fn(),
}))
vi.mock('../../../../apps/desktop/electron/server/ssh-link-ipc', () => ({
  registerSshLinkIpc: () => ({ open: io.open, closeAll: vi.fn() }),
}))
vi.mock('../../../../apps/desktop/electron/server/ssh-install/ipc', () => ({
  registerServerSshInstallIpc: vi.fn(),
}))
vi.mock('../../../../apps/desktop/electron/server/ssh-uninstall-ipc', () => ({
  registerServerSshUninstallIpc: vi.fn(),
}))

const machine = (deviceId: string, ownerUserId: string): SshMachine => ({
  deviceId, ownerUserId, destination: 'example.invalid', display: deviceId, addedAt: '2026-01-01T00:00:00Z',
})
const runtime: WindowDeviceActionsRuntime = {
  capability: vi.fn(), rpcHandlers: vi.fn(), callLocal: vi.fn(), setLocalEventSink: vi.fn(),
  readLocal: vi.fn(), ungrantedGroup: vi.fn(), connect: vi.fn(), registerIpc: vi.fn(),
  macHelper: vi.fn(), onCapabilityChanged: vi.fn(), dispose: vi.fn(),
  accounts: { answer: vi.fn(), accountGone: vi.fn(), shown: vi.fn() },
}
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('SSH links at desktop startup', () => {
  it('waits for the renderer after signing out of A, then opens only links for the reported account', async () => {
    const machines = [machine('machine-a', 'owner-a'), machine('machine-b', 'owner-b')]
    for (const reported of [null, { userId: 'owner-b', accessToken: 'token-b' }]) {
      io.open.mockClear()
      let pushed: PushedRuntimeAuth = undefined
      const known = Promise.withResolvers<void>()
      const provider = createPushedRuntimeAuthProvider(() => pushed, { requestRenewal: vi.fn() })
      const deps = {
        serverMode: false,
        sshMachineStore: { list: () => machines, remember: vi.fn(), forget: vi.fn(), onChange: vi.fn() },
        state: { mainWindow: null, crossMachineRequester: null, sshLinks: null, tunnelMachines: null, closeTunnelMachines: null, emdashBridge: null },
        pushedHumanAuth: () => pushed,
        desktopAuthProvider: () => provider,
        readAuth: () => provider.getAuth(),
        rendererAccountKnown: known.promise,
        requireAuth: vi.fn(),
        windowDeviceActions: () => runtime,
        crossMachine: vi.fn(),
        localAccountSocket: null,
        localAccountOf: null,
      }
      installSshMachines(deps)
      await nextTurn()
      expect(io.open).not.toHaveBeenCalled()

      pushed = reported
      known.resolve()
      await nextTurn()
      expect(io.open.mock.calls).toEqual(reported ? [['machine-b']] : [])
    }
  })
})
