// @vitest-environment jsdom
// 只用手机的新号也要认领免费额度:账号登录后,安卓按 ANDROID_ID、iOS 按 identifierForVendor 认领,与桌面同一份规矩、同一个设备哈希。
// 一次失败不能把这个账号整次启动挡在外面;正在问的不重发;问定了的不再问;退避期间的唤醒不算尝试;计时器只替定它的账号问。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deviceClaimHash } from '../../../../apps/desktop/shared/device-free-credits'

type RpcAnswer = { data: unknown; error: { message: string } | null }
const h = vi.hoisted(() => {
  const tokenFor = (who: string) => `x.${btoa(JSON.stringify({ app_metadata: {} }))}.${who}`
  return {
    tokenFor,
    session: { user: { id: 'owner' }, access_token: tokenFor('owner') } as { user: { id: string }; access_token: string } | null,
    listeners: [] as Array<() => void>,
    platform: 'android',
    official: true,
    rpc: vi.fn(async (_name: string, _args: unknown): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: { status: 'granted', device_accounts: 1 }, error: null })),
    client: vi.fn((_options: { schema: string; accessToken: () => Promise<string> }) => ({ rpc: h.rpc })),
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
vi.mock('@gugu/core/cloud/optionalServices', () => ({ officialServicesEnabled: () => h.official }))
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
/** Waits (setImmediate, wall clock from performance.now: neither is faked) until `check` passes. */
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
/** The token each RPC went out with, in order. */
const tokensSent = () => Promise.all(h.client.mock.calls.map(([options]) => options.accessToken()))
/** Moves the fake clock (timers and Date) to `ms` after the test started. */
let t0 = 0
const at = async (ms: number) => { await vi.advanceTimersByTimeAsync(t0 + ms - Date.now()) }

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
  h.official = true
  h.session = { user: { id: 'owner' }, access_token: h.tokenFor('owner') }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  t0 = Date.now()
  // The per-owner claim state lives in the module (it survives an effect remount): a fresh module per test.
  vi.resetModules()
  const { startPhoneFreeCredits } = await import('../../../../apps/desktop/src/mobile/phone-free-credits/startPhoneFreeCredits')
  const { readPhoneFreeCreditsStatus } = await import('../../../../apps/desktop/src/mobile/phone-free-credits/phoneFreeCreditsStatus')
  module = { startPhoneFreeCredits, readPhoneFreeCreditsStatus }
})
afterEach(() => {
  stops.forEach(stop => stop())
  stops = []
  vi.useRealTimers()
})

it('claims once for the signed-in phone owner with the desktop device hash of ANDROID_ID', async () => {
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.client).toHaveBeenCalledWith(expect.objectContaining({ schema: 'billing' }))
  expect(h.rpc).toHaveBeenCalledExactlyOnceWith('claim_device_free_credits', { p_device_hash: await deviceClaimHash('android-id-1') })
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
  await expect(module.readPhoneFreeCreditsStatus('someone-else')).resolves.toBeNull()
  // Token refreshes publish the session again: a settled owner is not asked again.
  republish()
  await at(400_000)
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it('a failed first claim recovers without a restart, grants once and refreshes the balance', async () => {
  h.rpc.mockResolvedValueOnce(failed)
  start()
  await until(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.refresh).not.toHaveBeenCalled()
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBeNull()
  await at(15_000)
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
  republish()
  await at(400_000)
  await settle()
  expect(h.rpc).toHaveBeenCalledTimes(2)
})

it('wake-ups during the backoff do not spend attempts: a burst early on still leaves the later retries', async () => {
  let healthy = false
  h.rpc.mockImplementation(async () => healthy ? granted : failed)
  start()
  await until(() => expect(finished()).toBe(1))
  // Session republications (token refresh, profile update) 100/200/300 ms after the failure.
  for (const ms of [100, 200, 300]) { await at(ms); republish() }
  await settle()
  expect(h.rpc).toHaveBeenCalledTimes(1)
  await at(15_000)
  await until(() => expect(finished()).toBe(2))
  // The service is back at 16 s; more wake-ups before the next due time still do not ask.
  healthy = true
  await at(16_000)
  republish()
  await settle()
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await at(75_000)
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.rpc).toHaveBeenCalledTimes(3)
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
})

it('retries at 15 s, 1 min and 5 min, at most four attempts in a run (native id unreadable)', async () => {
  h.deviceId.mockRejectedValue(new Error('ANDROID_ID unavailable'))
  start()
  await until(() => expect(finished()).toBe(1))
  await at(14_999)
  await settle()
  expect(finished()).toBe(1)
  await at(15_000)
  await until(() => expect(finished()).toBe(2))
  await at(75_000)
  await until(() => expect(finished()).toBe(3))
  await at(375_000)
  await until(() => expect(finished()).toBe(4))
  await at(3_600_000)
  republish()
  await settle()
  expect(h.deviceId).toHaveBeenCalledTimes(4)
  expect(h.rpc).not.toHaveBeenCalled()
})

it("an owner's retry timer runs for that owner only: it neither asks as the next account nor cancels its retry", async () => {
  h.rpc.mockImplementation(async () => failed)
  start()
  await until(() => expect(finished()).toBe(1)) // A (owner) fails at 0 s
  await at(4_000)
  signIn('second')
  await until(() => expect(finished()).toBe(2)) // B fails at 4 s
  await at(15_000) // A's retry is due while B is signed in: nothing is asked
  await settle()
  expect(h.rpc).toHaveBeenCalledTimes(2)
  h.rpc.mockImplementation(async () => granted)
  await at(19_000) // B's own retry still runs at 19 s, as B
  await until(() => expect(finished()).toBe(3))
  await at(20_000)
  signIn('owner') // A is back: its retry is overdue and runs now, as A
  await until(() => expect(finished()).toBe(4))
  expect(await tokensSent()).toEqual([h.tokenFor('owner'), h.tokenFor('second'), h.tokenFor('second'), h.tokenFor('owner')])
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
  h.session = { user: { id: 'second' }, access_token: h.tokenFor('second') }
  await expect(module.readPhoneFreeCreditsStatus('second')).resolves.toBe('granted')
})

it("a late answer for the previous account keeps its receipt but does not reread the next account's balance", async () => {
  let answerFirst!: (value: RpcAnswer) => void
  h.rpc.mockImplementationOnce(() => new Promise(resolve => { answerFirst = resolve }))
    .mockImplementationOnce(async () => ({ data: { status: 'device_full', device_accounts: 5 }, error: null }))
  start()
  await until(() => expect(h.rpc).toHaveBeenCalledOnce())
  signIn('second')
  await until(() => expect(finished()).toBe(1)) // B: device_full
  answerFirst({ data: { status: 'already_claimed', device_accounts: 5 }, error: null })
  await until(() => expect(finished()).toBe(2))
  expect(h.refresh).not.toHaveBeenCalled()
  h.session = { user: { id: 'owner' }, access_token: h.tokenFor('owner') }
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('already_claimed')
})

it('an already_claimed answer from the server (grant landed, reply lost) refreshes the balance; a cached one does not', async () => {
  h.rpc.mockResolvedValueOnce({ data: { status: 'already_claimed', device_accounts: 1 }, error: null })
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('already_claimed')
  // Next start (fresh module, same storage): known locally, no request, no refresh.
  vi.resetModules()
  const again = await import('../../../../apps/desktop/src/mobile/phone-free-credits/startPhoneFreeCredits')
  stops.push(again.startPhoneFreeCredits())
  await until(() => expect(finished()).toBe(2))
  expect(h.rpc).toHaveBeenCalledOnce()
  expect(h.refresh).toHaveBeenCalledOnce()
})

it('a remount while a claim is in flight does not send a second request', async () => {
  let answer!: (value: RpcAnswer) => void
  h.rpc.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  const stop = start()
  await until(() => expect(h.rpc).toHaveBeenCalledOnce())
  stop()
  start()
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
  answer(granted)
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  await expect(module.readPhoneFreeCreditsStatus('owner')).resolves.toBe('granted')
})

it('a remount during the backoff keeps the due time', async () => {
  h.rpc.mockResolvedValueOnce(failed)
  const stop = start()
  await until(() => expect(finished()).toBe(1))
  stop()
  start()
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
  await at(15_000)
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.rpc).toHaveBeenCalledTimes(2)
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

it('does nothing in a browser, without official services, or signed out', async () => {
  h.platform = 'web'
  start()
  h.platform = 'android'
  h.official = false
  start()
  h.official = true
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
  await at(400_000)
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it('on iOS an unreadable identifierForVendor (locked after a restart) is retried like any failed attempt', async () => {
  h.platform = 'ios'
  h.iosDeviceId.mockRejectedValueOnce(new Error('identifierForVendor unavailable'))
  start()
  await until(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.rpc).not.toHaveBeenCalled()
  await at(15_000)
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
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
