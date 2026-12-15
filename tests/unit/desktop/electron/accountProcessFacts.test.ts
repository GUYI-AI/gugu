import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { replaceMachineFacts } from '../../../../apps/desktop/electron/foundation/machine-facts'
import { followDesktopControl, parseDesktopAccountInput } from '../../../../apps/desktop/electron/server/desktop-account-control'
import { hostDependencyStore } from '../../../../apps/desktop/electron/session/main/core/dependencies/host-dependency-store'
import { createDeviceHeartbeatHost } from '../../../../apps/desktop/electron/device-heartbeat-host'

const getPath = vi.hoisted(() => vi.fn(() => { throw new Error('account touched a machine file') }))
vi.mock('electron', () => ({ app: { getPath } }))
vi.mock('@main/db/client', () => ({ get db() { throw new Error('account adopted a machine record') } }))
vi.mock('@main/lib/logger', () => ({ log: {} }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeIdentityClient: vi.fn() }))

it('uses the window snapshot for dependencies and heartbeats, including removals, without opening any machine file', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1')
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  const stop = vi.fn()
  const changed = vi.fn()
  const { heartbeatRowSources } = createDeviceHeartbeatHost({
    serverMode: true, accountProcessDevice: null, getAuth: async () => null, loadEmdashBridge: () => null,
    deviceActionsRuntime: () => { throw new Error('account consulted window grants') },
    localCapabilitiesOnce: vi.fn(), warn: vi.fn(),
  })
  const choice = { kind: 'path', path: '/opt/codex' }
  const actions = { v: 1, actions: [], timezone: 'Asia/Shanghai' }
  try {
    await expect(hostDependencyStore.getSelection('local', 'codex')).rejects.toThrow('missing machine facts')
    parseDesktopAccountInput(JSON.stringify({
      account: 'account', directory: path.resolve('accounts/account'), key: 'key',
      facts: { hostDependencies: { selections: { codex: choice } }, deviceActions: actions },
    }))
    expect(await hostDependencyStore.getSelection('local', 'codex')).toEqual(choice)
    expect(heartbeatRowSources.deviceActions()).toEqual(actions)
    hostDependencyStore.onChanged.subscribe(changed)
    const record = { method: 'npm', realpath: '/bin/codex', version: '1' }
    const lines = async function* () {
      yield JSON.stringify({ op: 'facts', facts: { hostDependencies: { installRecords: { 'local:codex': record } }, deviceActions: null } })
      expect(await hostDependencyStore.getSelection('local', 'codex')).toBeNull()
      expect(await hostDependencyStore.getInstallRecord('local', 'codex')).toEqual(record)
      expect(heartbeatRowSources.deviceActions()).toBeNull()
      yield JSON.stringify({ op: 'facts', facts: { hostDependencies: {}, deviceActions: { v: 1, read_error: 'unavailable' } } })
    }
    await followDesktopControl(lines(), stop)
    expect(stop).toHaveBeenCalledOnce()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(heartbeatRowSources.deviceActions()).toEqual({ v: 1, read_error: 'unavailable' })
    expect(await hostDependencyStore.getInstallRecord('local', 'codex')).toBeNull()
    await expect(hostDependencyStore.setSelection('local', 'codex', null)).rejects.toThrow('read-only')
    await expect(hostDependencyStore.setInstallRecord('local', 'codex', null)).rejects.toThrow('read-only')
    expect(() => replaceMachineFacts({ deviceActions: [] })).toThrow('invalid machine facts')
    expect(getPath).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs() }
})
