// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'
import { freshReplicaAccount } from '../../../support/replicaAccount'

const phone = vi.hoisted(() => ({
  brand: 'OPPO', installKey: 'install-a', notifications: 'granted', battery: 'granted', importance: 4, updated: false,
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
  nativePhoneActions: { deviceInfo: async () => ({ brand: phone.brand, manufacturer: phone.brand, install_key: phone.installKey, registration_id: `registration-${phone.installKey}`, updated_install: phone.updated }), openSettings: phone.openPage },
}))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetup', () => ({ PhoneAgentSetup: () => createElement('form', { 'data-testid': 'agent-guide' }) }))
vi.mock('../../../../apps/desktop/src/components/ui/Sheet', () => ({ Sheet: ({ children }: { children: ReactNode }) => createElement('section', { role: 'dialog' }, children) }))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'reader' } }) }))
import { PhoneAgentSetupGate } from '../../../../apps/desktop/src/mobile/local-agent/PhoneAgentSetupGate'
import { firstNotificationRows, phoneMaker } from '../../../../apps/desktop/src/mobile/local-agent/notificationStep'
import { PhoneNotificationRows } from '../../../../apps/desktop/src/mobile/local-agent/PhoneNotificationRows'
import { requestAlertPermissionOnce } from '../../../../apps/desktop/src/lib/devices/systemPermissions'
import { writeDevicePreferences } from '../../../../apps/desktop/src/lib/devices/devicePreferences'

const active: Array<ReturnType<typeof createReactHarness>> = []
let owner = 0
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const value = (row: 'notify' | 'bg') => byId(`phone-notify-item-${row}`)?.dataset.value
const until = (id: string) => waitForCondition(() => !!byId(id), id)
const rowIs = (row: 'notify' | 'bg', state: string) => waitForCondition(() => value(row) === state, `${row} ${state}`)
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="phone-notify-item-"]')].map(row => `${row.dataset.testid!.split('-').pop()}:${row.dataset.value}`)
// The one black button of the page.
const black = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="phone-notify-"][data-variant="primary"]')].map(button => button.dataset.testid)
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
  Object.assign(phone, { brand: 'OPPO', installKey: 'install-a', notifications: 'granted', battery: 'granted', importance: 4, updated: false })
  phone.request.mockImplementation(async () => { phone.notifications = 'granted'; return 'granted' })
  phone.show.mockResolvedValue({ success: true, displayed: true })
})
afterEach(() => { for (const h of active.splice(0)) h.cleanup() })

describe('what a phone still needs for a message to arrive', () => {
  it.each([
    ['google', { notifications: 'prompt', battery: 'prompt' }, { notify: 'ask', bg: 'ask' }],
    ['OPPO', { notifications: 'blocked' }, { notify: 'blocked', bg: 'go' }],
    ['google', { importance: 3 }, { notify: 'banner' }],
    ['google', { battery: 'prompt' }, { bg: 'ask' }],
    ['google', {}, null],
    // A maker's own switch is not what the exemption reports: an exempt phone is still shown its row.
    ['OPPO', {}, { bg: 'go' }],
    ['OnePlus', {}, { bg: 'go' }],
    // Makers not checked on a real phone are asked once about what the system reports for them.
    ['Xiaomi', {}, { notify: 'seen', bg: 'go' }],
  ] as const)('%s with %o lists %o', async (brand, state, expected) => {
    Object.assign(phone, state)
    expect(await firstNotificationRows(false, phoneMaker(brand))).toEqual(expected)
  })
})

describe('the first-run notification page', () => {
  it('lists what is missing on one page, asks only from a button, ticks each row and leaves by itself, once per installation', async () => {
    phone.brand = 'google'; phone.notifications = 'prompt'; phone.battery = 'prompt'
    const h = await open(); await rowIs('notify', 'ask')
    expect(rows()).toEqual(['notify:ask', 'bg:ask'])
    expect(black()).toEqual(['phone-notify-notify-allow'])
    expect(byId('agent-guide')).toBeNull()
    // A chat opened underneath does not put the system's box over the page.
    requestAlertPermissionOnce()
    await act(async () => {})
    expect(phone.request).not.toHaveBeenCalled()
    await tap('phone-notify-notify-allow'); await rowIs('notify', 'on')
    expect(phone.request).toHaveBeenCalledExactlyOnceWith('notifications')
    expect(rows()).toEqual(['notify:on', 'bg:ask'])
    expect(black()).toEqual(['phone-notify-bg-allow'])
    phone.request.mockImplementation(async () => { phone.battery = 'granted'; return 'granted' })
    await tap('phone-notify-bg-allow'); await rowIs('bg', 'on')
    expect(phone.request).toHaveBeenLastCalledWith('batteryOptimization')
    await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
    h.cleanup()
    // Another account on the same phone: nothing is asked again.
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
  })
  it('opens the maker\'s page from its row and takes the person\'s word, asking for Android\'s exemption with it', async () => {
    phone.battery = 'prompt'
    phone.request.mockImplementation(async () => 'prompt')
    await open(); await rowIs('bg', 'go')
    expect(rows()).toEqual(['bg:go'])
    await tap('phone-notify-bg-open')
    expect(phone.openPage).toHaveBeenCalledExactlyOnceWith({ target: 'app' })
    expect(phone.request).not.toHaveBeenCalled()
    await comeBack(); await rowIs('bg', 'back')
    expect(byId('phone-notify-bg-open')).not.toBeNull()
    expect(black()).toEqual(['phone-notify-bg-done'])
    await tap('phone-notify-bg-done'); await until('agent-guide')
    expect(phone.request).toHaveBeenCalledExactlyOnceWith('batteryOptimization')
  })
  it('asks for no box when the person says done and the exemption is already given', async () => {
    await open(); await rowIs('bg', 'go')
    await tap('phone-notify-bg-open'); await comeBack(); await rowIs('bg', 'back')
    await tap('phone-notify-bg-done'); await until('agent-guide')
    expect(phone.request).not.toHaveBeenCalled()
  })
  it('shows nothing when everything is already given', async () => {
    phone.brand = 'google'
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
    expect(phone.request).not.toHaveBeenCalled()
  })
  it('opens the channel page for a banner that is off, and ticks the row on return', async () => {
    phone.importance = 3; phone.brand = 'google'
    await open(); await rowIs('notify', 'banner')
    await tap('phone-notify-notify-open')
    expect(phone.openChannel).toHaveBeenCalledExactlyOnceWith(false, false)
    phone.importance = 4
    await comeBack(); await rowIs('notify', 'on'); await until('agent-guide')
  })
  it('asks the person on a phone that cannot tell about its banner', async () => {
    phone.brand = 'Xiaomi'
    await open(); await rowIs('notify', 'seen')
    expect(phone.show).toHaveBeenCalledTimes(1)
    await tap('phone-notify-notify-no'); await rowIs('notify', 'banner')
    await tap('phone-notify-notify-open'); await comeBack(); await rowIs('notify', 'seen')
    await tap('phone-notify-notify-yes'); await rowIs('notify', 'on')
    expect(rows()).toEqual(['notify:on', 'bg:go'])
  })
  it.each([
    // Everything the phone can tell is given: the maker's switch and banner, which it cannot, do not stop anyone.
    ['Xiaomi', {}, []],
    ['OPPO', {}, []],
    ['Xiaomi', { battery: 'prompt' }, ['bg:go']],
    ['Xiaomi', { notifications: 'blocked' }, ['notify:blocked']],
    ['OPPO', { importance: 3 }, ['notify:banner']],
  ] as const)('stops someone who updated gugu only for what %s says is off: %o', async (brand, state, listed) => {
    Object.assign(phone, { brand, updated: true }, state)
    await open()
    await until(listed.length ? 'phone-notification-setup' : 'agent-guide')
    expect(rows()).toEqual(listed)
    expect(phone.show).not.toHaveBeenCalled()
  })
  it.each([
    ['notify', 'the channel page', { brand: 'google', importance: 3 }, '通知'],
    ['bg', 'the maker\'s page', { brand: 'OPPO' }, '后台运行'],
  ] as const)('says so on the %s row when %s does not open, and keeps the row', async (row, _what, state, name) => {
    Object.assign(phone, state)
    ;(row === 'bg' ? phone.openPage : phone.openChannel).mockRejectedValueOnce(new Error('no page'))
    await open(); await until(`phone-notify-${row}-open`)
    const before = rows()
    await tap(`phone-notify-${row}-open`)
    await waitForCondition(() => !!document.querySelector('[role="alert"]'), 'the hint')
    expect(document.querySelector('[role="alert"]')!.textContent).toContain(name)
    await comeBack()
    expect(rows()).toEqual(before)
    // Opening it again takes the hint away.
    await tap(`phone-notify-${row}-open`)
    await waitForCondition(() => !document.querySelector('[role="alert"]'), 'no hint')
  })
  it('can be put off as a whole, and does not return', async () => {
    phone.notifications = 'blocked'
    const h = await open(); await rowIs('notify', 'blocked')
    expect(rows()).toEqual(['notify:blocked', 'bg:go'])
    await tap('phone-notify-later'); await until('agent-guide')
    h.cleanup()
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
  })
})

describe('the first-run notification page stays out of the way', () => {
  afterEach(() => writeDevicePreferences({ chatMessages: true }))
  it('lists nothing for someone who switched chat notifications off in Gugu', async () => {
    Object.assign(phone, { brand: 'Xiaomi', updated: true, notifications: 'blocked', battery: 'prompt' })
    writeDevicePreferences({ chatMessages: false })
    await open(); await until('agent-guide')
    expect(byId('phone-notification-setup')).toBeNull()
  })
  it('does not leave the system box to the first chat opened after "Not now"', async () => {
    phone.notifications = 'prompt'
    await open(); await rowIs('notify', 'ask')
    await tap('phone-notify-later'); await until('agent-guide')
    requestAlertPermissionOnce()
    await act(async () => {})
    expect(phone.request).not.toHaveBeenCalled()
  })
  it('closes even when the web storage cannot keep that it was seen', async () => {
    phone.notifications = 'blocked'
    await open(); await rowIs('notify', 'blocked')
    const real = localStorage, refused = vi.fn()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => real.getItem(key), removeItem: (key: string) => real.removeItem(key),
      setItem: (key: string, stored: string) => {
        if (!key.startsWith('gugu.phoneNotificationSetup')) return real.setItem(key, stored)
        refused(); throw new DOMException('full', 'QuotaExceededError')
      },
    })
    const escaped = vi.fn(), logged = vi.spyOn(console, 'warn').mockImplementation(() => {})
    window.addEventListener('error', escaped)
    try {
      await tap('phone-notify-later'); await until('agent-guide')
      expect(byId('phone-notification-setup')).toBeNull()
      expect(refused).toHaveBeenCalledOnce()
      expect(escaped).not.toHaveBeenCalled()
      expect(logged.mock.calls).toEqual([['[actions/notificationStep] notification page not marked as seen', { error: 'QuotaExceededError: full' }]])
    } finally { window.removeEventListener('error', escaped); logged.mockRestore(); vi.unstubAllGlobals() }
  })
})

describe('a row of My → Notifications opens the same page with that row alone', () => {
  async function openRows() {
    await freshReplicaAccount(`notify-owner-${++owner}`)
    const h = createReactHarness(); active.push(h)
    await h.render(createNode(PhoneNotificationRows))
  }
  it.each([
    // Nothing says whether a banner shows on this phone, so the page asks; it never claims the banner is off.
    ['Xiaomi', 4, 'look', 'seen'],
    ['google', 3, 'off', 'banner'],
  ])('%s with channel importance %i: the banner row reads %s and opens %s', async (brand, importance, shown, state) => {
    Object.assign(phone, { brand, importance })
    await openRows()
    await waitForCondition(() => byId('phone-notify-row-banner')?.dataset.value === shown, `banner row ${shown}`)
    await tap('phone-notify-row-banner'); await rowIs('notify', state)
    expect(rows()).toEqual([`notify:${state}`])
  })
})
