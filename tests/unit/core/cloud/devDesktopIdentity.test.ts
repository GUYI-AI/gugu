import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  deterministicDeviceId, resolveLocalDeviceId, syncDeviceHeartbeat, type DeviceHeartbeatTableClient,
} from '@gugu/core/cloud/deviceRuntime'

vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), platform: () => 'linux' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: (file: string, options: BufferEncoding) =>
    file === '/etc/machine-id' ? Promise.resolve('same-hardware') : fs.readFile(file, options) }
})

const beta = {
  GUGU_TIER: 'beta', GUGU_BUILD_DISTRIBUTION: 'local', GUGU_DB_TARGET: 'shared-test',
  GUGU_USER_DATA_DIR: join(homedir(), '.gugu-dev-client', 'user-data'),
}

async function register(changes: NodeJS.ProcessEnv = {}) {
  const env = { ...beta, ...changes }
  const rows: { device_id: string; machine_id: string; label: string }[] = []
  const client: DeviceHeartbeatTableClient = {
    rpc: async (_name, args) => {
      if (!('p_device' in args)) throw new Error('unexpected cleanup')
      const { p_device } = args
      rows.push(p_device)
      return { data: { device_id: p_device.device_id, created: true }, error: null }
    },
    from: () => { throw new Error('expected full registration') },
  }
  const account = { userId: 'owner', deviceKind: 'desktop' as const }
  const deviceId = await resolveLocalDeviceId({ ...account, env, heartbeatClient: client, deviceIdCacheWriter: async () => {} })
  await syncDeviceHeartbeat(client, { ...account, deviceId, capabilities: { runtimes: [] } }, env)
  expect(rows).toHaveLength(2)
  expect(rows[1]).toMatchObject({ device_id: deviceId, machine_id: rows[0]!.machine_id, label: rows[0]!.label })
  return rows[0]!
}

it('keeps the existing acceptance device without requiring its old label override', async () => {
  const dev = await register()
  expect(dev.device_id).toBe(deterministicDeviceId('beta-dev:same-hardware', 'owner', 'beta'))
  expect(dev.label).toContain('开发版')
  expect((await register({ GUGU_DEV_DEVICE_LABEL: 'Renamed' })).device_id).toBe(dev.device_id)
})

it('separates simultaneous development profiles without publishing their paths', async () => {
  const first = await register({ GUGU_USER_DATA_DIR: '/private/one' })
  const again = await register({ GUGU_USER_DATA_DIR: '/private/one/.' })
  const other = await register({ GUGU_USER_DATA_DIR: '/private/two' })
  expect(first.device_id).toBe(again.device_id)
  expect(first.device_id).not.toBe(other.device_id)
  expect(first.label).not.toBe(other.label)
  expect(first.machine_id).not.toContain('/private')
})

it.each([{ GUGU_BUILD_DISTRIBUTION: 'published' }, { GUGU_TIER: 'production' }, { GUGU_DB_TARGET: 'other' }])(
  'preserves regular device identity for %o', async changes => {
    const row = await register({ ...changes, GUGU_DEV_DEVICE_LABEL: 'Dev only' })
    expect(row.machine_id).toBe('same-hardware')
    expect(row.label).not.toBe('Dev only')
  },
)
