// @vitest-environment jsdom
// 只用手机的新号也要认领免费额度:安卓在账号登录后按 ANDROID_ID 认领一次,与桌面同一份规矩、同一个设备哈希。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deviceClaimHash } from '../../../../apps/desktop/shared/device-free-credits'

const h = vi.hoisted(() => {
  const personalToken = `x.${btoa(JSON.stringify({ app_metadata: {} }))}.y`
  return {
    personalToken,
    session: { user: { id: 'owner' }, access_token: personalToken } as { user: { id: string }; access_token: string } | null,
    listeners: [] as Array<() => void>,
    platform: 'android',
    official: true,
    rpc: vi.fn(async (_name: string, _args: unknown) => ({ data: { status: 'granted', device_accounts: 1 } as unknown, error: null as { message: string } | null })),
    client: vi.fn((_options: { schema: string }) => ({ rpc: h.rpc })),
    deviceId: vi.fn(async () => ({ id: 'android-id-1' })),
    refresh: vi.fn(async () => {}),
    warn: vi.fn(),
  }
})
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => h.platform, isPluginAvailable: () => true } }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ officialServicesEnabled: () => h.official }))
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: h.client }))
vi.mock('@/lib/authBoundedFetch', () => ({ authBoundedFetch: vi.fn() }))
vi.mock('@/lib/billing', () => ({ refreshSpendingPower: h.refresh }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: h.warn, info: vi.fn() }) }))
vi.mock('@/lib/sessionPublication', () => ({
  getRendererSession: () => h.session,
  observeRendererSession: (listener: () => void) => { h.listeners.push(listener); return () => {} },
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', () => ({ nativePhoneActions: { freeCreditsDeviceId: h.deviceId } }))

const { startAndroidFreeCredits } = await import('../../../../apps/desktop/src/mobile/android-free-credits/startAndroidFreeCredits')
const { readAndroidFreeCreditsStatus } = await import('../../../../apps/desktop/src/mobile/android-free-credits/androidFreeCreditsStatus')
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

let stop: () => void = () => {}
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  h.listeners.length = 0
  h.platform = 'android'
  h.official = true
  h.session = { user: { id: 'owner' }, access_token: h.personalToken }
})
afterEach(() => stop())

it('claims once for the signed-in phone owner with the desktop device hash of ANDROID_ID', async () => {
  stop = startAndroidFreeCredits()
  await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce())
  expect(h.client).toHaveBeenCalledWith(expect.objectContaining({ schema: 'billing' }))
  expect(h.rpc).toHaveBeenCalledExactlyOnceWith('claim_device_free_credits', { p_device_hash: await deviceClaimHash('android-id-1') })
  expect(h.refresh).toHaveBeenCalledOnce()
  await expect(readAndroidFreeCreditsStatus('owner')).resolves.toBe('granted')
  await expect(readAndroidFreeCreditsStatus('someone-else')).resolves.toBeNull()
  // Token refreshes publish the session again; the same owner is not asked twice in one run.
  h.listeners.forEach(listener => listener())
  await settle()
  expect(h.rpc).toHaveBeenCalledOnce()
})

it('claims again for the next account after a switch', async () => {
  stop = startAndroidFreeCredits()
  await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1))
  h.session = { user: { id: 'second' }, access_token: h.personalToken }
  h.listeners.forEach(listener => listener())
  await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(2))
  expect(h.rpc).toHaveBeenCalledTimes(2)
  await expect(readAndroidFreeCreditsStatus('second')).resolves.toBe('granted')
})

it('does nothing off Android, without official services, or signed out', async () => {
  h.platform = 'ios'
  startAndroidFreeCredits()()
  h.platform = 'android'
  h.official = false
  startAndroidFreeCredits()()
  h.official = true
  h.session = null
  stop = startAndroidFreeCredits()
  await settle()
  expect(h.deviceId).not.toHaveBeenCalled()
  expect(h.rpc).not.toHaveBeenCalled()
})

it('records nothing when the claim fails, so the next start asks again', async () => {
  h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
  stop = startAndroidFreeCredits()
  await vi.waitFor(() => expect(h.warn).toHaveBeenCalledOnce())
  expect(h.refresh).not.toHaveBeenCalled()
  await expect(readAndroidFreeCreditsStatus('owner')).resolves.toBeNull()
})
