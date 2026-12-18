// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { prepareAndroidPushSignOut } from '@/mobile/android-push/startAndroidPush'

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
