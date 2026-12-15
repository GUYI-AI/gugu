// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishRendererSession } from '../../../../apps/desktop/src/lib/sessionPublication'
import { startAndroidPush } from '../../../../apps/desktop/src/mobile/android-push/startAndroidPush'

const push = vi.hoisted(() => ({
  synchronize: vi.fn(async () => {}),
  logError: vi.fn(),
  native: { addListener: vi.fn(async () => ({ remove: vi.fn(async () => {}) })) },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => push.native,
}))
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: vi.fn() }))
vi.mock('@/platform', () => ({ platform: { subscribeAppForeground: () => () => {} } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: push.logError }) }))
vi.mock('@/lib/authBoundedFetch', () => ({ authBoundedFetch: vi.fn() }))
vi.mock('@/lib/devicePreferences', () => ({
  readDevicePreferences: () => ({ chatMessages: true, chatSound: false }),
  subscribeDevicePreferences: () => () => {},
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDeviceSettings', () => ({
  cachedPhoneInstallation: () => ({ cachedInstallId: null, cachedBinding: null }),
}))
vi.mock('../../../../apps/desktop/src/mobile/android-push/androidPushSync', () => ({
  AndroidPushSync: class { synchronize = push.synchronize; withdraw = vi.fn(); retire = vi.fn(); bindingForTap = vi.fn() },
}))

// A non-empty stored token whose payload segment is not base64 JSON.
const malformed = { access_token: 'not-a-jwt', user: { id: 'owner' } } as Session
const signedIn = (sessionId: string) => ({
  access_token: `h.${btoa(JSON.stringify({ session_id: sessionId })).replace(/=+$/, '')}.s`, user: { id: 'owner' },
}) as Session

let stop: (() => void) | undefined
beforeEach(() => { vi.clearAllMocks(); publishRendererSession('BOOT_RESTORING', null) })
afterEach(() => { stop?.(); stop = undefined })

it('cold start with a malformed stored token starts with no push scope instead of throwing', () => {
  publishRendererSession('INITIAL_SESSION', malformed)
  expect(() => { stop = startAndroidPush() }).not.toThrow()
  expect(push.synchronize).toHaveBeenCalledWith(null, expect.anything())
  expect(push.logError).toHaveBeenCalledWith({}, 'Cannot read Android push scope from access token')
  expect(JSON.stringify(push.logError.mock.calls)).not.toContain(malformed.access_token)
})

it('a malformed token published after mount withdraws the push scope instead of throwing', () => {
  const sessionId = '00000000-0000-4000-8000-000000000001'
  publishRendererSession('INITIAL_SESSION', signedIn(sessionId))
  stop = startAndroidPush()
  expect(push.synchronize).toHaveBeenLastCalledWith({ ownerId: 'owner', sessionId }, expect.anything())
  expect(() => publishRendererSession('TOKEN_REFRESHED', malformed)).not.toThrow()
  expect(push.synchronize).toHaveBeenLastCalledWith(null, expect.anything())
  expect(JSON.stringify(push.logError.mock.calls)).not.toContain(malformed.access_token)
})
