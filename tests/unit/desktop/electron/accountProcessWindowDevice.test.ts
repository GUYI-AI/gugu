import { afterEach, expect, it, vi } from 'vitest'

const writes = vi.hoisted(() => ({ clients: 0 }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => {
    writes.clients += 1
    return { rpc: () => { throw new Error('the window wrote a device row') }, from: () => { throw new Error('the window wrote a device row') } }
  },
}))

afterEach(() => { vi.unstubAllEnvs(); writes.clients = 0 })

// Each account process is the only writer of its device row: a window whose accounts run in their own processes reads
// the id its account process reported and never resolves one itself, because resolving registers the row.
it('takes the device id its account process reported and writes no device row', async () => {
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  const { createDeviceHeartbeatHost } = await import('../../../../apps/desktop/electron/device-heartbeat-host')
  const host = createDeviceHeartbeatHost({
    serverMode: false,
    accountProcessDevice: async ({ owner } = {}) => (owner === undefined || owner === 'account-a' ? 'device-of-account-a' : null),
    getAuth: async () => ({ accessToken: 'token', userId: 'account-a' }),
    loadEmdashBridge: () => null,
    deviceActionsRuntime: () => ({ capability: () => ({}) }) as never,
    localCapabilitiesOnce: async () => ({}) as never,
    warn: () => undefined,
  })
  await expect(host.localDeviceId()).resolves.toBe('device-of-account-a')
  await expect(host.localDeviceId({ reportUnreadable: true, owner: 'account-a' })).resolves.toBe('device-of-account-a')
  await expect(host.localDeviceId({ owner: 'account-b' })).resolves.toBeNull()
  expect(writes.clients).toBe(0)
})
