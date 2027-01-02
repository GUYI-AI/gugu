// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { prepareAndroidPushSignOut } from '@/mobile/android-push/startAndroidPush'
import { androidPushReleaseEntry } from '@/platform/mobileRuntimeRegistry'

const push = vi.hoisted(() => ({
  rpc: vi.fn(), revoke: vi.fn(), status: vi.fn(),
  install: '11111111-1111-4111-8111-111111111111', session: '22222222-2222-4222-8222-222222222222',
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => push,
}))
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: () => ({ rpc: push.rpc }) }))
vi.mock('@/lib/authBoundedFetch', () => ({ authBoundedFetch: vi.fn() }))
vi.mock('@/platform', () => ({ platform: {} }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({}) }))
vi.mock('@/lib/devicePreferences', () => ({}))
vi.mock('@/mobile/phone-device/phoneDeviceSettings', () => ({ cachedPhoneInstallation: () => ({}) }))

beforeEach(() => {
  vi.clearAllMocks()
  publishRendererSession('INITIAL_SESSION', {
    access_token: 'h.' + btoa(JSON.stringify({ session_id: push.session })) + '.s', user: { id: 'owner' },
  } as Session)
  push.status.mockResolvedValue({ ownerId: 'owner', installationId: push.install, deviceId: 'phone-' + push.install + '-owner',
    provider: null, topic: 'app.gugu.chat', environment: 'production', allowed: false })
})
afterEach(() => {
  publishRendererSession('SIGNED_OUT', null)
  localStorage.clear()
})

it('clears local notifications on community sign-out without contacting the push service', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set() })
  await prepareAndroidPushSignOut('owner')
  expect(push.rpc).not.toHaveBeenCalled()
  expect(push.revoke).toHaveBeenCalledWith(expect.objectContaining({ localOnly: true }))
})

it('does not discard a receipt when a previously available service disappears', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set() })
  const key = 'gugu.androidPush.v1:' + push.install + ':owner:' + push.session
  localStorage.setItem(key, 'previous')
  await expect(prepareAndroidPushSignOut()).rejects.toThrow('still requires cleanup')
  expect(localStorage.getItem(key)).toBe('previous')
  expect(push.rpc).not.toHaveBeenCalled()
})

it('requires the original close receipt on a cold official sign-out', async () => {
  push.rpc.mockResolvedValue({ data: null, error: null })
  await expect(prepareAndroidPushSignOut()).rejects.toThrow('not confirmed')
  expect(push.rpc).toHaveBeenCalledWith('mobile_push_close_installation', expect.objectContaining({ p_original_session_id: push.session }))
  expect(push.revoke).not.toHaveBeenCalled()
})

it('gives up only this login\'s registration when another account is switched to, keeping the login and the device token', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['mobile_push']) })
  const key = 'gugu.androidPush.v1:' + push.install + ':owner:' + push.session
  const receipt = { registration_id: '33333333-3333-4333-8333-333333333333', generation: '44444444-4444-4444-8444-444444444444' }
  localStorage.setItem(key, JSON.stringify(receipt))
  push.rpc.mockResolvedValue({ data: true, error: null })
  await androidPushReleaseEntry.get()()
  // Never mobile_push_close_installation: that fences the login, and it is switched back to.
  expect(push.rpc).toHaveBeenCalledExactlyOnceWith('mobile_push_revoke', {
    p_installation_id: push.install, p_registration_id: receipt.registration_id, p_generation: receipt.generation })
  expect(push.revoke).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner', localOnly: true }))
  expect(localStorage.getItem(key)).toBeNull()
})

it('keeps the wait subscription through permission off and on, then retires it on logout', async () => {
  const { AndroidPushSync } = await import('@/mobile/android-push/androidPushSync')
  const scope = { ownerId: 'A', sessionId: 'login-1' }
  const binding = { ownerId: 'A', installationId: push.install, deviceId: 'phone', provider: 'fcm', topic: 'app', environment: 'test', allowed: true }
  const prefs = { chatMessages: true, chatSound: true, taskEnabled: true, taskSound: true }
  const register = vi.fn(async () => ({ ...binding, token: 'test' }))
  const revokeNative = vi.fn(async () => undefined)
  const sync = new AndroidPushSync({
    status: async () => ({ ...binding }), register, revokeNative, authority: vi.fn(),
    save: async () => ({ registration_id: 'test', generation: '1' }),
    revoke: async () => true, close: async () => undefined,
  })
  await sync.synchronize(scope, prefs)
  binding.allowed = false
  await sync.synchronize(scope, prefs)
  binding.allowed = true
  await sync.synchronize(scope, prefs)
  expect(register).toHaveBeenCalledTimes(2)
  expect(revokeNative).toHaveBeenCalledExactlyOnceWith(scope, 'disabled')
  await sync.retire(scope)
  expect(revokeNative).toHaveBeenLastCalledWith(scope, 'logout')
})
