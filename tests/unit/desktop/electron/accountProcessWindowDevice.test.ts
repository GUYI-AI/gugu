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

// Each account process is the only writer of its device row: a window whose accounts run in their own processes
// resolves no device id, because resolving registers the row (once, then a heartbeat) under the signed-in account.
it('resolves no device id and writes no device row in a window whose accounts run in their own processes', async () => {
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  const { createDeviceHeartbeatHost } = await import('../../../../apps/desktop/electron/device-heartbeat-host')
  const host = createDeviceHeartbeatHost({
    serverMode: false,
    ownsDevice: false,
    getAuth: async () => ({ accessToken: 'token', userId: 'account-a' }),
    loadEmdashBridge: () => null,
    deviceActionsRuntime: () => ({ capability: () => ({}) }) as never,
    localCapabilitiesOnce: async () => ({}) as never,
    warn: () => undefined,
  })
  await expect(host.localDeviceId()).resolves.toBeNull()
  await expect(host.localDeviceId({ reportUnreadable: true })).resolves.toBeNull()
  expect(writes.clients).toBe(0)
})
