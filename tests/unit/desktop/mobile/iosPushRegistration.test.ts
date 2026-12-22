// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startIOSPush } from '../../../../apps/desktop/src/mobile/ios-push/startIOSPush'

const push = vi.hoisted(() => ({
  addListener: vi.fn(async () => ({ remove: vi.fn() })),
  suspend: vi.fn(async () => {}),
  configure: vi.fn(async () => {}),
  status: vi.fn(async () => ({ visibleAlertsAllowed: true })),
  register: vi.fn(async () => {}),
}))
// These cover the phone's own host, which the switch keeps off in the product (phoneAgentHostingOff.test.tsx covers off).
vi.mock('@gugu/core/shared/phoneAgentHosting', () => ({ PHONE_AGENT_HOSTING: true }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'ios', isPluginAvailable: () => true },
  registerPlugin: () => push,
}))
vi.mock('@/platform', () => ({ platform: { subscribeAppForeground: () => () => {} } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: vi.fn() }) }))
vi.mock('@/lib/supabase', () => ({ chatDb: {} }))
vi.mock('@/lib/devicePreferences', () => ({
  readDevicePreferences: () => ({ chatMessages: true, chatSound: false }),
  subscribeDevicePreferences: () => () => {},
}))

const binding = { ownerId: 'owner', deviceId: 'phone-install-owner', installationId: 'install' }
const host = { binding: { ...binding }, settings: {} as object }
let changed: () => void
vi.mock('@/mobile/ios-runtime/startIOSOwnerPublication', () => ({
  getIOSOwnerPublicationSnapshot: () => ({ status: 'ready', binding }),
  subscribeIOSOwnerPublication: () => () => {},
}))
vi.mock('@/mobile/ios-host/iosHostRuntime', () => ({
  iosHostRuntime: {
    getSnapshot: () => host,
    subscribe: (listener: () => void) => { changed = listener; return () => {} },
  },
}))

let stop: () => void
const absent = { status: 'unknown', error: { code: 'settings_unavailable' } }
beforeEach(() => {
  vi.clearAllMocks()
  host.binding = { ...binding }
  host.settings = absent
})
afterEach(() => stop())

it('registers chat when the first read reports no saved task preferences, then honors an explicit task choice', async () => {
  host.settings = { status: 'loading' }
  stop = startIOSPush()
  expect(push.suspend).toHaveBeenCalledOnce()
  host.settings = absent
  changed()
  await vi.waitFor(() => expect(push.register).toHaveBeenCalledOnce())
  expect(push.configure).toHaveBeenCalledWith({
    expectedBinding: binding, chatEnabled: true, chatSoundEnabled: false, taskEnabled: false, taskSoundEnabled: false,
  })
  host.settings = { status: 'ready', meta: { value: { enabled: true, sound: true } } }
  changed()
  await vi.waitFor(() => expect(push.register).toHaveBeenCalledTimes(2))
  expect(push.configure).toHaveBeenLastCalledWith(expect.objectContaining({ taskEnabled: true, taskSoundEnabled: true }))
})

it.each(['ownerId', 'installationId', 'deviceId'] as const)('suspends until the host matches the current %s', async key => {
  host.binding[key] = 'other'
  stop = startIOSPush()
  expect(push.suspend).toHaveBeenCalledOnce()
  host.binding = { ...binding }
  changed()
  await vi.waitFor(() => expect(push.register).toHaveBeenCalledOnce())
})

it.each(['host_not_ready', 'invalid_args', 'settings_unknown'])('keeps registration suspended on %s', code => {
  host.settings = { status: 'unknown', error: { code } }
  stop = startIOSPush()
  expect(push.suspend).toHaveBeenCalledOnce()
  expect(push.configure).not.toHaveBeenCalled()
})

it('still requires iOS authorization when only chat has a preference', async () => {
  push.status.mockResolvedValueOnce({ visibleAlertsAllowed: false })
  stop = startIOSPush()
  await vi.waitFor(() => expect(push.status).toHaveBeenCalledOnce())
  expect(push.register).not.toHaveBeenCalled()
})
