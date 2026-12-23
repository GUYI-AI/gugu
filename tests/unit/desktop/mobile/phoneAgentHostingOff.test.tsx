// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isAgentHostDevice } from '@gugu/core/cloud/devices'
import { deviceScopeError } from '@gugu/core/shared/deviceActions'
import { nativePhoneAgentHostAvailable } from '@/platform/phoneAgentHostCapability'
import { PhoneDeviceRoot } from '@/mobile/phone-device/PhoneDeviceRoot'
import { PhoneInstallationContext } from '@/mobile/local-agent/PhoneInstallationContext'
import { PhonePermissionsList } from '@/mobile/phone-device/PhonePermissionsList'
import { IOSHostRoot } from '@/mobile/ios-host/IOSHostRoot'
import { createReactHarness, device } from '../../../support/testHarness'

const runtime = vi.hoisted(() => ({ start: vi.fn(), retire: vi.fn(async () => {}), refresh: vi.fn(async () => {}) }))
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => true } }))
vi.mock('@/platform', () => ({ platform: { kind: 'capacitor', capabilities: { phoneDevice: true, phoneAgentHost: false }, systemPermissions: ['notifications'], checkSystemPermission: async () => 'granted', subscribeAppForeground: () => () => {} } }))
vi.mock('@/platform/ios', () => ({ iosPlatform: { capabilities: { phoneAgentHost: false } } }))
vi.mock('@/mobile/ios-host/iosHostRuntime', () => ({ iosHostRuntime: {} }))
vi.mock('@/mobile/ios-runtime/startIOSOwnerPublication', () => ({ getIOSOwnerPublicationSnapshot: () => ({ status: 'waiting', binding: null }), subscribeIOSOwnerPublication: () => () => {} }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }))
vi.mock('@/mobile/phone-device/phoneDeviceSettings', () => ({ usePhoneDeviceSettings: () => ({ enabled: true, hostEnabled: true, groups: {} }), connectPhoneActionGroupChoice: vi.fn(), setPhoneActionGroup: vi.fn() }))
vi.mock('@/mobile/phone-device/phoneDeviceRuntime', async () => {
  const { replica } = await vi.importActual<typeof import('@/lib/replica')>('@/lib/replica')
  return { startPhoneDevice: runtime.start, retirePhoneAgentHost: runtime.retire, refreshPhoneDevice: runtime.refresh,
    phoneOsState: replica({ name: 'phoneOsStateHostingOff', scope: 'device', read: async () => { throw new Error('not read') } }) }
})

let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness(); vi.clearAllMocks() })
afterEach(() => h.cleanup())

it('offers no phone as a place to run agents, whatever an older version still advertises', () => {
  const phone = device('phone', ['pi'], { is_online: true })
  phone.capabilities = { ...phone.capabilities, host_kind: 'phone', host_runtime_capability: 1 }
  expect(isAgentHostDevice(phone)).toBe(false)
  expect(isAgentHostDevice(device('mac', ['codex'], { is_online: true }))).toBe(true)
  expect(nativePhoneAgentHostAvailable('android')).toBe(false)
  expect(deviceScopeError('phone-install-owner').message).toMatch(/device:phone-install-owner.*不再运行智能体/)
  expect(deviceScopeError('mac').message).toContain('session_spawn')
})

it('retires a saved phone host instead of starting it', async () => {
  await h.render(<PhoneInstallationContext.Provider value="owner"><PhoneDeviceRoot /></PhoneInstallationContext.Provider>)
  expect(runtime.start).not.toHaveBeenCalled()
  expect(runtime.retire).toHaveBeenCalledExactlyOnceWith('owner')
})

it('does not start the iOS host', async () => {
  const start = vi.fn(() => () => {})
  await h.render(<IOSHostRoot runtime={{ start, getSnapshot: vi.fn(), subscribe: vi.fn(() => () => {}) }} />)
  expect(start).not.toHaveBeenCalled()
})

it('keeps the App permissions and drops what only a phone agent used', async () => {
  await h.render(<PhonePermissionsList ownerId="owner" />)
  await vi.waitFor(() => expect(h.container.querySelector('[data-testid="phone-device-system-notifications"]')?.textContent).toContain('已开启'))
  expect(h.container.querySelector('[data-testid^="phone-device-group-"]')).toBeNull()
  expect(h.container.querySelector('[role="alert"]')).toBeNull()
})
