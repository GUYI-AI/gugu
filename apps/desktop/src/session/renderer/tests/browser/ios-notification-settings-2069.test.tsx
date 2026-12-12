import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { freshReplicaAccount } from '../../../../../../../tests/support/replicaAccount'
import { GeneralSection } from '@/components/settings/GeneralSection'
import { PermissionsSection } from '@/components/settings/PermissionsSection'
import { i18n, LocalizationProvider } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import { ThemeProvider } from '@/store/theme'

const native = vi.hoisted(() => ({
  check: vi.fn(), open: vi.fn(), request: vi.fn(), calendarSettings: false,
  listeners: new Map<string, () => void>(),
}))
vi.mock('@capacitor/core', async original => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor,
    isNativePlatform: () => true, getPlatform: () => 'ios',
    isPluginAvailable: (name: string) => name === 'GuguPushNotifications',
  } }
})
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  checkPermissions: native.check,
} }))
vi.mock('capacitor-native-settings', () => ({ IOSSettings: { App: 'app', AppNotification: 'appNotification' }, NativeSettings: { openIOS: native.open } }))
// Device control's other parts reach the native owner and the account; they have their own tests. Only their place matters here.
vi.mock('@/mobile/ios-calendar/IOSCalendarPermissionsPage', () => ({
  IOSCalendarPermissionsPage: () => <section data-testid="ios-calendar-permissions">日历</section>,
}))
vi.mock('@/mobile/phone-device/PhonePermissionsList', () => ({ PhonePermissionsList: () => null }))
vi.mock('@/components/settings/DeviceActionsPage', () => ({ ThisDeviceActions: () => null }))
vi.mock('@capacitor/app', () => ({ App: {
  getState: async () => ({ isActive: true }),
  addListener: async (event: string, listener: () => void) => {
    native.listeners.set(event, listener)
    return { remove: async () => { native.listeners.delete(event) } }
  },
} }))
vi.mock('@/platform', async () => {
  const { iosPlatform } = await import('@/platform/ios')
  return { platform: { ...iosPlatform,
    // The native owner binding is the iOS runtime's concern; the settings surfaces only decide when to ask.
    requestSystemPermission: native.request,
    capabilities: { ...iosPlatform.capabilities, notifications: true, agentRuntime: false,
      get calendarSettings() { return native.calendarSettings } },
  } }
})

let h: ReturnType<typeof createReactHarness>
const row = () => page.getByTestId('settings-notifications-blocked')
async function render() {
  await h.render(<LocalizationProvider><ThemeProvider><div className="gg-pane" data-mobile><div className="gg-settings-body">
    <GeneralSection />
  </div></div></ThemeProvider></LocalizationProvider>)
  await expect.element(row()).toBeVisible()
}
beforeEach(async () => {
  vi.clearAllMocks()
  native.listeners.clear(); native.calendarSettings = false
  native.check.mockResolvedValue({ display: 'denied' })
  native.open.mockResolvedValue({ status: true })
  native.request.mockResolvedValue('granted')
  await freshReplicaAccount('notification-settings-reader')
  await i18n.changeLanguage('zh-CN')
  await page.viewport(1180, 820)
  h = createReactHarness()
})
afterEach(() => h.cleanup())

it('opens the iOS notification settings directly and refreshes the visible permission on resume without remounting', async () => {
  await render()
  await page.screenshot({ path: '__screenshots__/ios-notifications-after-component.png' })
  await expect.element(row()).toHaveTextContent('系统已阻止咕咕的通知。')
  await row().getByRole('button', { name: '打开系统设置', exact: true }).click()
  expect(native.open).toHaveBeenCalledExactlyOnceWith({ option: 'appNotification' })
  expect(native.request).not.toHaveBeenCalled()
  native.check.mockResolvedValue({ display: 'granted' })
  await act(async () => { native.listeners.get('resume')!() })
  await expect.element(row()).not.toBeInTheDocument()
  expect(native.check.mock.calls.length).toBeGreaterThan(1)
})

it('asks the system on a fresh install instead of sending the person to an empty settings page', async () => {
  native.check.mockResolvedValue({ display: 'prompt' })
  await render()
  await expect.element(row()).toHaveTextContent('咕咕的通知还没有开启。')
  await expect.element(row()).not.toHaveTextContent('系统已阻止')
  native.request.mockImplementation(async () => {
    native.check.mockResolvedValue({ display: 'granted' })
    return 'granted'
  })
  await row().getByRole('button', { name: '开启通知', exact: true }).click()
  expect(native.request).toHaveBeenCalledExactlyOnceWith('notifications')
  expect(native.open).not.toHaveBeenCalled()
  await expect.element(row()).not.toBeInTheDocument()
})

it('keeps the blocked state on returning without changing permission and allows another settings visit', async () => {
  await render()
  const button = row().getByRole('button', { name: '打开系统设置', exact: true })
  await button.click()
  await act(async () => { native.listeners.get('resume')!() })
  await expect.element(row()).toBeVisible()
  await button.click()
  expect(native.open).toHaveBeenCalledTimes(2)
  expect(native.request).not.toHaveBeenCalled()
})

it.each(['refused', 'error'])('shows directions when the native settings jump is %s', async failure => {
  if (failure === 'refused') native.open.mockResolvedValue({ status: false })
  else native.open.mockRejectedValue(new Error('native failure'))
  await render()
  await row().getByRole('button', { name: '打开系统设置', exact: true }).click()
  await expect.element(row().getByRole('status')).toHaveTextContent('无法打开系统设置')
  expect(h.container.textContent).not.toContain('native failure')
})

it('lists notifications in Device control above the calendar on iOS, where the hints send the person', async () => {
  native.calendarSettings = true
  native.check.mockResolvedValue({ display: 'prompt' })
  await h.render(<LocalizationProvider><ThemeProvider><div className="gg-pane" data-mobile><div className="gg-settings-body">
    <PermissionsSection />
  </div></div></ThemeProvider></LocalizationProvider>)
  const notifications = page.getByTestId('settings-permission-notifications')
  await expect.element(notifications).toHaveAttribute('data-permission-state', 'prompt')
  const calendar = page.getByTestId('ios-calendar-permissions')
  await expect.element(calendar).toBeVisible()
  expect(notifications.element().compareDocumentPosition(calendar.element()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // The calendar row has no leading icon; the notification row on the same page matches it.
  expect(notifications.element().querySelector('.size-7')).toBeNull()
  await notifications.click()
  expect(native.request).toHaveBeenCalledExactlyOnceWith('notifications')
})
