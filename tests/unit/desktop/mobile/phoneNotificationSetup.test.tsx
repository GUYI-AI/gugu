// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'
import { freshReplicaAccount } from '../../../support/replicaAccount'

const phone = vi.hoisted(() => ({
  brand: 'OPPO', installKey: 'install-a', notifications: 'granted', battery: 'granted', importance: 4,
  request: vi.fn(), openChannel: vi.fn(), openPage: vi.fn(), show: vi.fn(), foreground: [] as Array<() => void>,
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {
  kind: 'capacitor', systemPermissions: ['notifications', 'batteryOptimization'],
  capabilities: { notifications: true, phoneDevice: true, phoneAgentHost: true },
  checkSystemPermission: async (permission: string) => permission === 'notifications' ? phone.notifications : phone.battery,
  requestSystemPermission: phone.request, showNotification: phone.show,
  androidNotificationSettings: { read: async () => ({ enabled: phone.notifications === 'granted', importance: phone.importance }), open: phone.openChannel },
  subscribeAppForeground: (listener: () => void) => { phone.foreground.push(listener); return () => { phone.foreground = phone.foreground.filter(value => value !== listener) } },
} }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', () => ({
  nativePhoneActions: { deviceInfo: async () => ({ brand: phone.brand, manufacturer: phone.brand, install_key: phone.installKey, registration_id: `registration-${phone.installKey}` }), openSettings: phone.openPage },
}))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetup', () => ({ PhoneAgentSetup: () => createElement('form', { 'data-testid': 'agent-guide' }) }))
vi.mock('../../../../apps/desktop/src/components/ui/Sheet', () => ({ Sheet: ({ children }: { children: ReactNode }) => createElement('section', { role: 'dialog' }, children) }))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'reader' } }) }))
import { PhoneAgentSetupGate } from '../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetupGate'
import { firstNotificationStep, phoneMaker } from '../../../../apps/desktop/src/mobile/local-agent/notificationStep'
import { requestAlertPermissionOnce } from '../../../../apps/desktop/src/lib/devices/systemPermissions'

const active: Array<ReturnType<typeof createReactHarness>> = []
let owner = 0
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const step = () => byId('phone-notification-setup')?.dataset.step
const until = (id: string) => waitForCondition(() => !!byId(id), id)
const onStep = (name: string) => waitForCondition(() => step() === name, `step ${name}`)
const tap = async (id: string) => { await clickElement(byId(id)!) }
const comeBack = async () => act(async () => { for (const listener of [...phone.foreground]) listener() })
async function open() {
  await freshReplicaAccount(`notify-owner-${++owner}`)
  const h = createReactHarness(); active.push(h)
  await h.render(createNode(PhoneAgentSetupGate, { ownerId: `notify-owner-${owner}`, children: createElement('div') }))
  return h
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); phone.foreground = []
  Object.assign(phone, { brand: 'OPPO', installKey: 'install-a', notifications: 'granted', battery: 'granted', importance: 4 })
  phone.request.mockImplementation(async () => { phone.notifications = 'granted'; return 'granted' })
  phone.show.mockResolvedValue({ success: true, displayed: true })
})
afterEach(() => { for (const h of active.splice(0)) h.cleanup() })

describe('what a phone still needs for a message to arrive', () => {
  it.each([
    ['OPPO', { notifications: 'prompt' }, 'ask'],
    ['OPPO', { notifications: 'blocked' }, 'blocked'],
    ['OPPO', { importance: 3 }, 'banner'],
    ['OPPO', { battery: 'prompt' }, 'background'],
    ['google', { battery: 'prompt' }, 'background'],
    ['google', {}, null],
    // A maker's own switch is not what the exemption reports: an exempt phone is still shown its page.
    ['OPPO', {}, 'background'],
    ['OnePlus', {}, 'background'],
    // Makers not checked on a real phone are asked once about what the system reports for them.
    ['Xiaomi', {}, 'seen'],
  ] as const)('%s with %o starts at %s', async (brand, state, expected) => {
    Object.assign(phone, state)
    expect(await firstNotificationStep(false, phoneMaker(brand))).toBe(expected)
  })
})

describe('the first-run notification page', () => {
  it('asks only from its button, walks to what is missing, then hands over to the agent guide, once per installation', async () => {
    phone.notifications = 'prompt'; phone.battery = 'prompt'
    const h = await open(); await onStep('ask')
    expect(byId('agent-guide')).toBeNull()
    // A chat opened underneath does not put the system's box over the page.
    requestAlertPermissionOnce()
    await act(async () => {})
    expect(phone.request).not.toHaveBeenCalled()
    await tap('phone-notify-main'); await onStep('background')
    expect(phone.request).toHaveBeenCalledExactlyOnceWith('notifications')
    // Android's own box first; the maker's page is the next tap.
    phone.request.mockImplementation(async () => { phone.battery = 'granted'; return 'granted' })
    await tap('phone-notify-main')
    expect(phone.request).toHaveBeenLastCalledWith('batteryOptimization')
    expect(phone.openPage).not.toHaveBeenCalled()
    expect(step()).toBe('background')
    await tap('phone-notify-main')
    expect(phone.openPage).toHaveBeenCalledExactlyOnceWith({ target: 'app' })
    await comeBack(); await onStep('changed')
    await tap('phone-notify-yes'); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
    h.cleanup()
    // Another account on the same phone: nothing is asked again.
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
  })
  it('goes on to the maker\'s page when Android\'s box is refused', async () => {
    phone.battery = 'prompt'
    phone.request.mockImplementation(async () => 'prompt')
    await open(); await onStep('background')
    await tap('phone-notify-main'); await tap('phone-notify-main')
    expect(phone.request).toHaveBeenCalledExactlyOnceWith('batteryOptimization')
    expect(phone.openPage).toHaveBeenCalledExactlyOnceWith({ target: 'app' })
  })
  it('shows nothing when everything is already given', async () => {
    phone.brand = 'google'
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
    expect(phone.request).not.toHaveBeenCalled()
  })
  it('opens the channel page for a banner that is off, and moves on by itself on return', async () => {
    phone.importance = 3; phone.brand = 'google'
    await open(); await onStep('banner')
    await tap('phone-notify-main')
    expect(phone.openChannel).toHaveBeenCalledExactlyOnceWith(false, false)
    phone.importance = 4
    await comeBack(); await until('agent-guide')
  })
  it('can be put off, and does not return', async () => {
    phone.notifications = 'blocked'
    const h = await open(); await onStep('blocked')
    await tap('phone-notify-later'); await until('agent-guide')
    h.cleanup()
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
  })
})
