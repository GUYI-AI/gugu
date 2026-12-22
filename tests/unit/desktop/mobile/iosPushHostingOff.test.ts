// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { startIOSPush } from '../../../../apps/desktop/src/mobile/ios-push/startIOSPush'

const push = vi.hoisted(() => ({
  addListener: vi.fn(async () => ({ remove: vi.fn() })), suspend: vi.fn(async () => {}), configure: vi.fn(async () => {}),
  status: vi.fn(async () => ({ visibleAlertsAllowed: true })), register: vi.fn(async () => {}),
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios', isPluginAvailable: () => true }, registerPlugin: () => push }))
vi.mock('@/platform', () => ({ platform: { subscribeAppForeground: () => () => {} } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: vi.fn() }) }))
vi.mock('@/lib/supabase', () => ({ chatDb: {} }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => ({ chatMessages: true, chatSound: true }), subscribeDevicePreferences: () => () => {} }))
const binding = { ownerId: 'owner', deviceId: 'phone-install-owner', installationId: 'install' }
vi.mock('@/mobile/ios-runtime/startIOSOwnerPublication', () => ({ getIOSOwnerPublicationSnapshot: () => ({ status: 'ready', binding }), subscribeIOSOwnerPublication: () => () => {} }))
vi.mock('@/mobile/ios-host/iosHostRuntime', () => ({ iosHostRuntime: { getSnapshot: () => ({ binding: null, settings: { status: 'unknown', error: null } }), subscribe: () => () => {} } }))

it('registers chat alerts from the signed-in owner alone when no phone host ever starts', async () => {
  const stop = startIOSPush()
  await vi.waitFor(() => expect(push.register).toHaveBeenCalledWith({ expectedBinding: binding }))
  expect(push.configure).toHaveBeenCalledWith({ expectedBinding: binding, chatEnabled: true, chatSoundEnabled: true, taskEnabled: false, taskSoundEnabled: false })
  expect(push.suspend).not.toHaveBeenCalled()
  stop()
})
