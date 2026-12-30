import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { freshReplicaAccount } from '../../../../../../../tests/support/replicaAccount'
import { NotificationsSection } from '@/components/settings/GeneralSection'
import { PermissionsSection } from '@/components/settings/PermissionsSection'
import { i18n, LocalizationProvider } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import { ThemeProvider } from '@/store/theme'

const native = vi.hoisted(() => ({
  check: vi.fn(), open: vi.fn(), request: vi.fn(), banner: vi.fn(), calendarSettings: false,
  resume: new Set<() => void>(),
}))
vi.mock('@capacitor/core', async original => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor,
    isNativePlatform: () => true, getPlatform: () => 'ios',
    isPluginAvailable: (name: string) => name === 'GuguPushNotifications',
  } }
})
// The account's settings open the native sign-in store, which this page does not have.
vi.mock('@/lib/ownSettings', () => ({ useOwnUserSetting: () => ({ state: 'value', value: false }), updateOwnSettingsKey: vi.fn() }))
vi.mock('@/lib/groups/sandboxRule', async () => {
  const { replica } = await import('@/lib/replica')
  return { sandboxRuleOn: () => false, writeSandboxRule: vi.fn(), sandboxRuleRequired: replica({ name: 'sandboxRuleRequired', scope: 'account', read: async () => false }) }
})
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  checkPermissions: native.check,
} }))
vi.mock('capacitor-native-settings', () => ({ IOSSettings: { App: 'app' }, NativeSettings: { openIOS: native.open } }))
// Device control's other parts reach the native owner and the account; they have their own tests. Only their place matters here.
vi.mock('@/mobile/ios-calendar/IOSCalendarPermissionsPage', () => ({
  IOSCalendarPermissionsPage: () => <section data-testid="ios-calendar-permissions">日历</section>,
}))
vi.mock('@/mobile/phone-device/PhonePermissionsList', () => ({ PhonePermissionsList: () => null }))
vi.mock('@/components/settings/DeviceActionsPage', () => ({ ThisDeviceActions: () => null }))
vi.mock('@capacitor/app', () => ({ App: {
  getState: async () => ({ isActive: true }),
  addListener: async (event: string, listener: () => void) => {
    if (event === 'resume') native.resume.add(listener)
    return { remove: async () => { native.resume.delete(listener) } }
  },
} }))
vi.mock('@/platform', async () => {
  const { iosPlatform } = await import('@/platform/ios')
  return { platform: { ...iosPlatform,
    // The native owner binding is the iOS runtime's concern; the settings surfaces only decide when to ask.
    requestSystemPermission: native.request,
    readBannerStyle: native.banner,
    capabilities: { ...iosPlatform.capabilities, notifications: true, agentRuntime: false,
      get calendarSettings() { return native.calendarSettings } },
  } }
})

let h: ReturnType<typeof createReactHarness>
const row = (id: string) => page.getByTestId(`phone-notify-row-${id}`)
async function mount(section: React.ReactNode) {
  await h.render(<LocalizationProvider><ThemeProvider><div className="gg-pane" data-mobile><div className="gg-settings-body">
    {section}
  </div></div></ThemeProvider></LocalizationProvider>)
}
async function render(allowed: 'on' | 'off') {
  await mount(<NotificationsSection />)
  await expect.element(row('allow')).toHaveAttribute('data-value', allowed)
}
beforeEach(async () => {
  vi.clearAllMocks()
  native.resume.clear(); native.calendarSettings = false
  native.check.mockResolvedValue({ display: 'denied' })
  native.open.mockResolvedValue({ status: true })
  native.request.mockResolvedValue('granted')
  native.banner.mockResolvedValue('banner')
  await freshReplicaAccount('notification-settings-reader')
  await i18n.changeLanguage('zh-CN')
  await page.viewport(1180, 820)
  h = createReactHarness()
})
afterEach(() => h.cleanup())

it('opens the iOS app settings for a refused permission and reads it again on resume without remounting', async () => {
  await render('off')
  await page.screenshot({ path: '__screenshots__/ios-notifications-after-component.png' })
  await row('allow').click()
  expect(native.open).toHaveBeenCalledExactlyOnceWith({ option: 'app' })
  expect(native.request).not.toHaveBeenCalled()
  native.check.mockResolvedValue({ display: 'granted' })
  await act(async () => { for (const listener of [...native.resume]) listener() })
  await expect.element(row('allow')).toHaveAttribute('data-value', 'on')
  await expect.element(row('banner')).toHaveAttribute('data-value', 'on')
})

it('asks the system on a fresh install instead of sending the person to an empty settings page', async () => {
  native.check.mockResolvedValue({ display: 'prompt' })
  await render('off')
  native.request.mockImplementation(async () => {
    native.check.mockResolvedValue({ display: 'granted' })
    return 'granted'
  })
  await row('allow').click()
  expect(native.request).toHaveBeenCalledExactlyOnceWith('notifications')
  expect(native.open).not.toHaveBeenCalled()
  await expect.element(row('allow')).toHaveAttribute('data-value', 'on')
})

it('says a banner that is switched off is off, though notifications are allowed', async () => {
  native.check.mockResolvedValue({ display: 'granted' })
  native.banner.mockResolvedValue('none')
  await render('on')
  await expect.element(row('banner')).toHaveAttribute('data-value', 'off')
})

it.each(['refused', 'error'])('shows directions when the native settings jump is %s', async failure => {
  if (failure === 'refused') native.open.mockResolvedValue({ status: false })
  else native.open.mockRejectedValue(new Error('native failure'))
  await render('off')
  await row('allow').click()
  await expect.element(page.getByRole('alert')).toHaveTextContent('无法打开系统设置')
  expect(h.container.textContent).not.toContain('native failure')
})

it('leaves notifications to their own page: Device control keeps the calendar only', async () => {
  native.calendarSettings = true
  await mount(<PermissionsSection />)
  await expect.element(page.getByTestId('ios-calendar-permissions')).toBeVisible()
  await expect.element(page.getByTestId('settings-permission-notifications')).not.toBeInTheDocument()
})
