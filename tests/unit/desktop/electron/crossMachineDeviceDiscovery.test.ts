import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { expect, it, vi } from 'vitest'
import { sharedDeviceActionCaller } from '../../../../apps/desktop/electron/cross-machine-host'
import type { DeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/foundation/host-locale-store'
import { makeIdentityClient } from '../../../../apps/desktop/electron/supabase'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeIdentityClient: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/device-rpc-requester', () => ({}))
vi.mock('../../../../apps/desktop/electron/device-action-results', () => ({}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-agent-mapping', () => ({}))

it('describes no devices when the discovery query returns a null JSON body', async () => {
  const fetchDevices = vi.fn(async () => Response.json(null))
  const client = createGuguSupabaseClient({
    url: 'https://devices.fixture.invalid',
    anonKey: 'fixture-key',
    schema: 'identity',
    wrapFetch: () => fetchDevices,
  })
  vi.mocked(makeIdentityClient).mockReturnValue(client)
  const runtime: DeviceActionsRuntime = {
    capability: vi.fn(), rpcHandlers: vi.fn(), callLocal: vi.fn(), setLocalEventSink: vi.fn(),
    readLocal: vi.fn(), ungrantedGroup: vi.fn(), connect: vi.fn(), registerIpc: vi.fn(),
    macHelper: vi.fn(), onGrantsChanged: vi.fn(), dispose: vi.fn(),
  }
  const caller = sharedDeviceActionCaller({
    crossMachine: vi.fn(),
    desktopAuthProvider: () => ({ getAuth: async () => ({ userId: 'owner', accessToken: 'fixture-key' }) }),
    localDeviceId: async () => 'local-device',
    deviceActionsRuntime: () => runtime,
    state: { crossMachineRequester: null },
  })

  await expect(caller.describe()).resolves.toEqual([])
  expect(fetchDevices).toHaveBeenCalledTimes(1)

  installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
  await expect(caller.describe('nope')).rejects.toThrow('Your account has no device nope.')
})
