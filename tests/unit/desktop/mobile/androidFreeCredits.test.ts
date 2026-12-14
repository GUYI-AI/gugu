// @vitest-environment jsdom
// 只用手机的新号也要认领免费额度:安卓在账号登录后按 ANDROID_ID 认领,与桌面同一份规矩、同一个设备哈希。
// 一次失败不能把这个账号整次启动挡在外面;正在问的不重发;问定了的不再问。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deviceClaimHash } from '../../../../apps/desktop/shared/device-free-credits'

type RpcAnswer = { data: unknown; error: { message: string } | null }
const h = vi.hoisted(() => {
  const personalToken = `x.${btoa(JSON.stringify({ app_metadata: {} }))}.y`
  return {
    personalToken,
    session: { user: { id: 'owner' }, access_token: personalToken } as { user: { id: string }; access_token: string } | null,
    listeners: [] as Array<() => void>,
    platform: 'android',
    official: true,
    rpc: vi.fn(async (_name: string, _args: unknown): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: { status: 'granted', device_accounts: 1 }, error: null })),
    client: vi.fn((_options: { schema: string }) => ({ rpc: h.rpc })),
    deviceId: vi.fn(async () => ({ id: 'android-id-1' })),
    refresh: vi.fn(async () => {}),
    warn: vi.fn(),
    info: vi.fn(),
  }
})
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => h.platform, isPluginAvailable: () => true } }))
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
/** Waits (real clock, setImmediate) until `check` passes: the claim chain (store, native id, WebCrypto digest, RPC) takes
 * a varying number of turns on a slow runner. Never a timer, so fake timers do not move. */
async function until(check: () => unknown): Promise<void> {
  const end = Date.now() + 5_000
  for (;;) {
    try { await check(); return } catch (error) { if (Date.now() > end) throw error }
    await tick()
  }
}
/** Lets a claim that should not happen get its chance to happen, before asserting it did not. */
const settle = async () => { for (let i = 0; i < 200; i++) await tick() }
/** Attempts finished so far: each ends in a warning (failed) or an info line (answered or cached). */
const finished = () => h.warn.mock.calls.length + h.info.mock.calls.length
const republish = () => { [...h.listeners].forEach(listener => listener()) }

let module: {
  startAndroidFreeCredits: () => () => void
  readAndroidFreeCreditsStatus: (expectedUserId?: string) => Promise<string | null>
}
let stops: Array<() => void> = []
const start = () => { const stop = module.startAndroidFreeCredits(); stops.push(stop); return stop }

beforeEach(async () => {
  vi.clearAllMocks()
  h.rpc.mockImplementation(async () => granted)
  h.deviceId.mockImplementation(async () => ({ id: 'android-id-1' }))
  localStorage.clear()
  h.listeners.length = 0
  h.platform = 'android'
  h.official = true
  h.session = { user: { id: 'owner' }, access_token: h.personalToken }
  // The per-owner claim state lives in the module (it survives an effect remount): a fresh module per test.
  vi.resetModules()
  const { startAndroidFreeCredits } = await import('../../../../apps/desktop/src/mobile/android-free-credits/startAndroidFreeCredits')
  const { readAndroidFreeCreditsStatus } = await import('../../../../apps/desktop/src/mobile/android-free-credits/androidFreeCreditsStatus')
  module = { startAndroidFreeCredits, readAndroidFreeCreditsStatus }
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
  expect(h.refresh).toHaveBeenCalledOnce()
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBe('granted')
  await expect(module.readAndroidFreeCreditsStatus('someone-else')).resolves.toBeNull()
  // Token refreshes publish the session again, the network comes back: a settled owner is not asked again.
  republish()
  window.dispatchEvent(new Event('online'))
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it('a failed first claim recovers without a restart, grants once and refreshes the balance', async () => {
  h.rpc.mockResolvedValueOnce(failed)
  start()
  await until(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.refresh).not.toHaveBeenCalled()
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBeNull()
  // The network comes back: asked again in the same run.
  window.dispatchEvent(new Event('online'))
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBe('granted')
  republish()
  window.dispatchEvent(new Event('online'))
  await settle()
  expect(h.rpc).toHaveBeenCalledTimes(2)
})

it('retries on its own after a failure (native id unreadable), bounded to three more tries per run', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.deviceId.mockRejectedValue(new Error('ANDROID_ID unavailable'))
  start()
  // Each step moves the clock only after the attempt before it has failed and set its retry.
  await until(() => expect(finished()).toBe(1))
  expect(h.deviceId).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(15_000)
  await until(() => expect(finished()).toBe(2))
  expect(h.deviceId).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(60_000)
  await until(() => expect(finished()).toBe(3))
  await vi.advanceTimersByTimeAsync(300_000)
  await until(() => expect(finished()).toBe(4))
  expect(h.deviceId).toHaveBeenCalledTimes(4)
  // Out of tries: neither time nor triggers ask again until the next start.
  await vi.advanceTimersByTimeAsync(3_600_000)
  republish()
  window.dispatchEvent(new Event('online'))
  await settle()
  expect(h.deviceId).toHaveBeenCalledTimes(4)
  expect(h.rpc).not.toHaveBeenCalled()
})

it('an already_claimed answer from the server (grant landed, reply lost) refreshes the balance; a cached one does not', async () => {
  h.rpc.mockResolvedValueOnce({ data: { status: 'already_claimed', device_accounts: 1 }, error: null })
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledOnce())
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBe('already_claimed')
  // Next start (fresh module, same storage): known locally, no request, no refresh.
  vi.resetModules()
  const again = await import('../../../../apps/desktop/src/mobile/android-free-credits/startAndroidFreeCredits')
  stops.push(again.startAndroidFreeCredits())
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
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBe('granted')
})

it('claims for the next account after a switch, keeping each account its own record', async () => {
  start()
  await until(() => expect(h.refresh).toHaveBeenCalledTimes(1))
  h.session = { user: { id: 'second' }, access_token: h.personalToken }
  republish()
  await until(() => expect(h.refresh).toHaveBeenCalledTimes(2))
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await expect(module.readAndroidFreeCreditsStatus('second')).resolves.toBe('granted')
  h.session = { user: { id: 'owner' }, access_token: h.personalToken }
  await expect(module.readAndroidFreeCreditsStatus('owner')).resolves.toBe('granted')
})

it('does nothing off Android, without official services, or signed out', async () => {
  h.platform = 'ios'
  start()
  h.platform = 'android'
  h.official = false
  start()
  h.official = true
  h.session = null
  start()
  await settle()
  expect(h.deviceId).not.toHaveBeenCalled()
  expect(h.rpc).not.toHaveBeenCalled()
})
