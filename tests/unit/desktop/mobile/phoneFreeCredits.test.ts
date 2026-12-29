// @vitest-environment jsdom
// 只用手机的新号也要认领免费额度:账号登录后,安卓按 ANDROID_ID、iOS 按 identifierForVendor 认领,与桌面同一份规矩、同一个设备哈希。
// 每个账号每次启动问一次;失败不记,下次启动再问;换号交错时各记各的。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { deviceClaimHash } from '../../../../apps/desktop/shared/device-free-credits'

type RpcAnswer = { data: unknown; error: { message: string } | null }
const h = vi.hoisted(() => {
  const tokenFor = (who: string) => `x.${btoa(JSON.stringify({ app_metadata: {} }))}.${who}`
  return {
    tokenFor,
    session: { user: { id: 'owner' }, access_token: tokenFor('owner') } as { user: { id: string }; access_token: string } | null,
    listeners: [] as Array<() => void>,
    platform: 'android',
    rpc: vi.fn(async (_name: string, _args: unknown): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: { status: 'granted', device_accounts: 1 }, error: null })),
    schema: vi.fn((_name: string) => ({ rpc: h.rpc })),
    client: vi.fn((_options: { schema?: string; accessToken: () => Promise<string> }) => ({ schema: h.schema })),
    deviceId: vi.fn(async () => ({ id: 'android-id-1' })),
    iosDeviceId: vi.fn(async () => ({ id: 'IOS-VENDOR-ID-1' })),
    plugins: new Set(['GuguPhoneActions', 'GuguDeviceIdentity']),
    refresh: vi.fn(async () => {}),
    warn: vi.fn(),
    info: vi.fn(),
  }
})
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => h.platform, isPluginAvailable: (name: string) => h.plugins.has(name) },
  registerPlugin: (name: string) => {
    if (name !== 'GuguDeviceIdentity') throw new Error(`unexpected plugin ${name}`)
    return { freeCreditsDeviceId: h.iosDeviceId }
  },
}))
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: h.client }))
vi.mock('@/lib/authBoundedFetch', () => ({ authBoundedFetch: vi.fn() }))
vi.mock('@/lib/billing', () => ({ refreshSpendingPower: h.refresh }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: h.warn, info: h.info }) }))
vi.mock('@/lib/sessionPublication', () => ({
  getRendererSession: () => h.session,
  observeRendererSession: (listener: () => void) => {
    h.listeners.push(listener)
    return () => { h.listeners.splice(h.listeners.indexOf(listener), 1) }
  },
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', () => ({ nativePhoneActions: { freeCreditsDeviceId: h.deviceId } }))

const granted: RpcAnswer = { data: { status: 'granted', device_accounts: 1 }, error: null }
const failed: RpcAnswer = { data: null, error: { message: 'fetch failed' } }
const tick = () => new Promise(resolve => setImmediate(resolve))
/** Waits (setImmediate, wall clock from performance.now) until `check` passes. */
async function until(check: () => unknown): Promise<void> {
  const end = performance.now() + 5_000
  for (;;) {
    try { await check(); return } catch (error) { if (performance.now() > end) throw error }
    await tick()
  }
}
/** Lets a claim that should not happen get its chance to happen, before asserting it did not. */
const settle = async () => { for (let i = 0; i < 200; i++) await tick() }
/** Attempts finished so far: each ends in a warning (failed) or an info line (answered or cached). */
const finished = () => h.warn.mock.calls.length + h.info.mock.calls.length
const republish = () => { [...h.listeners].forEach(listener => listener()) }
const signIn = (who: string) => { h.session = { user: { id: who }, access_token: h.tokenFor(who) }; republish() }

let module: {
  startPhoneFreeCredits: () => () => void
  readPhoneFreeCreditsStatus: (expectedUserId?: string) => Promise<string | null>
}
let stops: Array<() => void> = []
const start = () => { const stop = module.startPhoneFreeCredits(); stops.push(stop); return stop }

beforeEach(async () => {
  vi.clearAllMocks()
  h.rpc.mockImplementation(async () => granted)
  h.deviceId.mockImplementation(async () => ({ id: 'android-id-1' }))
  h.iosDeviceId.mockImplementation(async () => ({ id: 'IOS-VENDOR-ID-1' }))
  h.plugins = new Set(['GuguPhoneActions', 'GuguDeviceIdentity'])
  localStorage.clear()
  h.listeners.length = 0
  h.platform = 'android'
  h.session = { user: { id: 'owner' }, access_token: h.tokenFor('owner') }
  const { startPhoneFreeCredits } = await import('../../../../apps/desktop/src/mobile/phone-free-credits/startPhoneFreeCredits')
  const { readPhoneFreeCreditsStatus } = await import('../../../../apps/desktop/src/mobile/phone-free-credits/phoneFreeCreditsStatus')
  module = { startPhoneFreeCredits, readPhoneFreeCreditsStatus }
})
afterEach(() => {
  stops.forEach(stop => stop())
  stops = []
})

it('claims once for the signed-in phone owner with the desktop device hash of ANDROID_ID', async () => {
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.client.mock.calls[0]![0]).not.toHaveProperty('schema')
  expect(h.schema).toHaveBeenCalledExactlyOnceWith('billing')
  expect(h.rpc).toHaveBeenCalledExactlyOnceWith('claim_device_free_credits', { p_device_hash: await deviceClaimHash('android-id-1') })
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
  await expect(module.readPhoneFreeCreditsStatus('someone-else')).resolves.toBeNull()
  // Token refreshes publish the session again; the same owner is not asked twice in one run.
  republish()
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it("a late answer for the previous account keeps its receipt next to the next account's", async () => {
  let answerFirst!: (value: RpcAnswer) => void
  h.rpc.mockImplementationOnce(() => new Promise(resolve => { answerFirst = resolve }))
    .mockImplementationOnce(async () => ({ data: { status: 'device_full', device_accounts: 5 }, error: null }))
  start()
  await until(() => expect(h.rpc).toHaveBeenCalledOnce())
  signIn('second')
  await until(() => expect(finished()).toBe(1)) // B: device_full
  answerFirst({ data: { status: 'already_claimed', device_accounts: 5 }, error: null })
  await until(() => expect(finished()).toBe(2))
  expect(h.refresh).not.toHaveBeenCalled() // the answer is the previous account's: not this account's balance
  await expect(module.readPhoneFreeCreditsStatus('second')).resolves.toBe('device_full')
  h.session = { user: { id: 'owner' }, access_token: h.tokenFor('owner') }
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('already_claimed')
})

it('a grant whose answer was lost (already_claimed on the next start) refreshes the balance', async () => {
  h.rpc.mockResolvedValueOnce({ data: { status: 'already_claimed', device_accounts: 1 }, error: null })
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('already_claimed')
})

it('records nothing when the claim fails, so the next start asks again', async () => {
  h.rpc.mockResolvedValueOnce(failed)
  start()
  await until(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.refresh).not.toHaveBeenCalled()
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBeNull()
})

it('claims for the next account after a switch, keeping each account its own record', async () => {
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledTimes(1))
  signIn('second')
  await until(() => expect(h.refresh).toHaveBeenCalledTimes(2))
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await expect(module.readPhoneFreeCreditsStatus('second')).resolves.toBe('granted')
  h.session = { user: { id: 'owner' }, access_token: h.tokenFor('owner') }
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
})

// @@@billing-transport-gate: even when started, an installation without billing gets no claim request.
it('sends no claim to an installation without billing, and records nothing', async () => {
  resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(['team_org']) })
  start()
  await until(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.schema).not.toHaveBeenCalled()
  expect(h.rpc).not.toHaveBeenCalled()
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBeNull()
})

// Installations without billing never start it (App.tsx: useCapability('billing')).
it('does nothing in a browser or signed out', async () => {
  h.platform = 'web'
  start()
  h.platform = 'android'
  h.session = null
  start()
  await settle()
  expect(h.deviceId).not.toHaveBeenCalled()
  expect(h.iosDeviceId).not.toHaveBeenCalled()
  expect(h.rpc).not.toHaveBeenCalled()
})

it('on iOS claims once with the desktop device hash of identifierForVendor, and the account sees its status', async () => {
  h.platform = 'ios'
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.iosDeviceId).toHaveBeenCalledOnce()
  expect(h.deviceId).not.toHaveBeenCalled()
  expect(h.rpc).toHaveBeenCalledExactlyOnceWith('claim_device_free_credits', { p_device_hash: await deviceClaimHash('IOS-VENDOR-ID-1') })
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
  republish()
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it('a shell without its native identity plugin does not claim (older iOS or Android builds)', async () => {
  h.plugins = new Set()
  h.platform = 'ios'
  start()
  h.platform = 'android'
  start()
  await settle()
  expect(h.iosDeviceId).not.toHaveBeenCalled()
  expect(h.deviceId).not.toHaveBeenCalled()
  expect(h.rpc).not.toHaveBeenCalled()
})
