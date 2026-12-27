import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { DeviceClaimDeps } from '../../../../apps/desktop/shared/device-free-credits'

const auth = { userId: 'owner', accessToken: 'token' }
const storePath = '/fixture/userdata/device-free-credits.json'
const store = { path: storePath }

function loadCreditsWiring() {
  const getAuth = vi.fn<() => Promise<typeof auth | null>>().mockResolvedValue(auth)
  const provider = { getAuth }
  const capabilityOffered = vi.fn(async (name: string) => name === 'billing')
  const claimDeviceFreeCredits = vi.fn(async (_deps: DeviceClaimDeps, _auth: typeof auth) => 'granted')
  const rpc = vi.fn(async () => ({ data: 'granted', error: null }))
  const identityClient = { fixture: 'identity client' }
  const billingSchema = vi.fn(async (_client: unknown) => ({ rpc }))
  const globals = {
    app: { getPath: () => '/fixture/userdata' },
    dataPath: join,
    capabilityOffered,
    billingSchema,
    claimDeviceFreeCredits,
    resolveMachineHardwareId: vi.fn(),
    makeIdentityClient: vi.fn(() => identityClient),
    readDeviceClaimStatus: vi.fn(async () => 'previous'),
    fileDeviceClaimStore: vi.fn((path: string) => ({ path })),
    createLogger: () => ({ warn: vi.fn(), info: vi.fn() }),
    ipcMain: { handle: vi.fn<(_channel: string, _handle: (event?: unknown, expectedUserId?: unknown) => Promise<string | null>) => void>() },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/device-free-credits-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const claim = runInNewContext(`${outputText}\nexports.registerDeviceFreeCreditsHost(currentAuthProvider)`, {
    require: () => globals,
    exports: {},
    currentAuthProvider: () => provider,
  }) as (
    authProvider: typeof provider, owner: string,
  ) => Promise<void>
  const [channel, status] = globals.ipcMain.handle.mock.calls[0]!
  return { claim, channel, status, getAuth, provider, rpc, identityClient, ...globals }
}

describe('device free credits host wiring', () => {
  it('skips disabled services and uses credentials only for the current owner', async () => {
    const f = loadCreditsWiring()
    f.capabilityOffered.mockResolvedValueOnce(false)
    await f.claim(f.provider, 'owner')
    expect(f.getAuth).not.toHaveBeenCalled()
    await f.claim(f.provider, 'other')
    expect(f.claimDeviceFreeCredits).not.toHaveBeenCalled()
    f.getAuth.mockRejectedValueOnce(new Error('expired'))
    await expect(f.claim(f.provider, 'owner')).resolves.toBeUndefined()
    expect(f.claimDeviceFreeCredits).not.toHaveBeenCalled()
    await f.claim(f.provider, 'owner')
    const [deps, claimAuth] = f.claimDeviceFreeCredits.mock.calls[0]!
    expect(claimAuth).toBe(auth)
    expect(deps).toMatchObject({ store, machineId: f.resolveMachineHardwareId })
    await expect(deps.claim('token', 'device-hash')).resolves.toBe('granted')
    expect(f.makeIdentityClient).toHaveBeenCalledExactlyOnceWith('token')
    expect(f.billingSchema).toHaveBeenCalledExactlyOnceWith(f.identityClient)
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith('claim_device_free_credits', { p_device_hash: 'device-hash' })
  })

  it('keeps the same status channel and reads the cached row for the authenticated user', async () => {
    const f = loadCreditsWiring()
    expect(f.channel).toBe('device:free-credits-status')
    await expect(f.status()).resolves.toBe('previous')
    expect(f.readDeviceClaimStatus).toHaveBeenCalledExactlyOnceWith(store, 'owner')
    f.getAuth.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('expired'))
    await expect(f.status()).resolves.toBeNull()
    await expect(f.status()).rejects.toThrow('expired')
    expect(f.readDeviceClaimStatus).toHaveBeenCalledOnce()
  })

  it('does not read the previous account’s receipt when the expected voice account no longer owns the host', async () => {
    const f = loadCreditsWiring()
    f.getAuth.mockResolvedValue({ ...auth, userId: 'next-account' })
    await expect(f.status(undefined, 'owner')).resolves.toBeNull()
    expect(f.readDeviceClaimStatus).not.toHaveBeenCalled()
    await expect(f.status(undefined, 'next-account')).resolves.toBe('previous')
    expect(f.readDeviceClaimStatus).toHaveBeenCalledExactlyOnceWith(store, 'next-account')
  })
})
