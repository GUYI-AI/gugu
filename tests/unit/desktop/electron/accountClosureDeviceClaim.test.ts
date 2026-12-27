import { describe, expect, it, vi } from 'vitest'
import { getDesktopClosureHost, type DesktopClosureHostDeps } from '../../../../apps/desktop/electron/account-closure-host'

const server = vi.hoisted(() => ({ refusal: null as string | null, writes: 0 }))
vi.mock('electron', () => ({ app: { getPath: () => '/profile' } }))
vi.mock('@gugu/core/cloud/deviceRuntime', () => ({ readCachedDeviceId: async () => 'device' }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => ({ from: () => ({ update: () => ({ eq: async () => {
    server.writes += 1
    return { error: server.refusal === null ? null : { message: server.refusal } }
  } }) }) }),
}))

const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const claims = { sub: owner, role: 'authenticated', session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
const accessToken = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`

/** The closure's stop of an account that runs in its own process: the process ends, the window claims its device row. */
function stopOwner() {
  const accounts = { directory: () => '/account', stop: vi.fn(async () => {}), restart: vi.fn(), signOut: vi.fn(async () => {}) }
  const host = getDesktopClosureHost({
    serverMode: false, accounts,
    state: { desktopClosureBootReady: true, pushedHumanAuth: { userId: owner, accessToken }, desktopClosureService: undefined },
    loadEmdashBridge: () => ({ createDesktopAccountClosureHost: (ports: unknown) => ports }),
    humanAuthUserId: () => owner,
  } as unknown as DesktopClosureHostDeps) as unknown as { stopOwner(ownerId: string): Promise<void> }
  return host.stopOwner(owner)
}

describe("the window's claim of a closing account's device row", () => {
  it('takes a row an earlier preparation sealed as claimed, and no other refusal', async () => {
    await stopOwner()
    server.refusal = 'DEVICE_CLOSURE_PREPARING'
    await expect(stopOwner()).resolves.toBeUndefined()
    server.refusal = 'permission denied for table gugu_devices'
    await expect(stopOwner()).rejects.toThrow('permission denied')
    expect(server.writes).toBe(3)
  })
})
