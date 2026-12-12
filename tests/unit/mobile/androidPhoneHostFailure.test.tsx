// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PhoneAgentHostControl } from '@/mobile/local-agent/PhoneAgentHostControl'
import { createNode, createReactHarness } from '../../support/testHarness'

const { phone } = vi.hoisted(() => ({ phone: vi.fn() }))

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' } }))
vi.mock('@/platform', () => ({ platform: { capabilities: { phoneAgentHost: true } } }))
vi.mock('@/mobile/local-agent/nativeAgent', () => ({ phoneAgentAvailable: () => true }))
vi.mock('@/mobile/phone-device/phoneDeviceRuntime', () => ({
  usePhoneDevice: phone,
}))
vi.mock('@/mobile/phone-device/phoneDeviceSettings', () => ({ usePhoneDeviceSettings: () => ({ hostEnabled: true }) }))
vi.mock('react-i18next', async original => ({ ...await original<object>(), useTranslation: () => ({ t: (key: string) => key }) }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

it('shows the Android host failure and restart without exposing the channel diagnostic', async () => {
  phone.mockReturnValue({ link: { state: 'error', message: 'SYNTHETIC_CHANNEL_DIAGNOSTIC' }, host: null })
  await harness.render(createNode(PhoneAgentHostControl, { ownerId: 'fixture' }))
  const view = document.querySelector('[data-testid="phone-agent-host-settings"]')
  expect(view?.querySelector('[role=status]')?.textContent).toBe('devices.phoneActions.host.failed')
  expect(view?.querySelector('[role=alert]')?.textContent).toBe('devices.phoneActions.host.operationFailed')
  expect(view?.textContent).toContain('devices.phoneActions.host.restart')
  expect(view?.textContent).not.toContain('SYNTHETIC_CHANNEL_DIAGNOSTIC')
})

it.each(['error', 'message'])('keeps the existing Android failure text instead of host.%s', async (field) => {
  const diagnostic = 'SYNTHETIC_NATIVE_HOST_DIAGNOSTIC'
  phone.mockReturnValue({
    link: { state: 'error' },
    host: { ownerId: 'fixture', status: 'failed', [field]: diagnostic },
  })
  await harness.render(createNode(PhoneAgentHostControl, { ownerId: 'fixture' }))
  const view = document.querySelector('[data-testid="phone-agent-host-settings"]')
  expect(view?.querySelector('[role=status]')?.textContent).toBe('devices.phoneActions.host.failed')
  expect(view?.querySelector('[role=alert]')?.textContent).toBe('devices.phoneActions.host.operationFailed')
  expect(view?.textContent).not.toContain(diagnostic)
})
