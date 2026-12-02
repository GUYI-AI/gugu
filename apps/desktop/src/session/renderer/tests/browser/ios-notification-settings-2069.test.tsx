import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { freshReplicaAccount } from '../../../../../../../tests/support/replicaAccount'
import { GeneralSection } from '@/components/settings/GeneralSection'
import { i18n, LocalizationProvider } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import { ThemeProvider } from '@/store/theme'
import type { AppPlatform } from '@/platform/types'

const native = vi.hoisted(() => ({
  os: 'ios', kind: 'capacitor' as AppPlatform['kind'],
  check: vi.fn(), open: vi.fn(), request: vi.fn(),
  listeners: new Map<string, () => void>(),
}))
vi.mock('@capacitor/core', async original => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor,
    isNativePlatform: () => true, getPlatform: () => native.os,
    isPluginAvailable: (name: string) => name === 'GuguPushNotifications',
  } }
})
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  checkPermissions: native.check, requestPermissions: native.request,
} }))
vi.mock('capacitor-native-settings', () => ({ IOSSettings: { App: 'app' }, NativeSettings: { openIOS: native.open } }))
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
    get kind() { return native.kind },
    capabilities: { ...iosPlatform.capabilities, notifications: true, agentRuntime: false, calendarSettings: false },
  } }
})

let h: ReturnType<typeof createReactHarness>
const row = () => page.getByTestId('settings-notifications-blocked')
async function render() {
  const onOpenPermissions = vi.fn()
  await h.render(<LocalizationProvider><ThemeProvider><div className="gg-pane" data-mobile><div className="gg-settings-body">
    <GeneralSection onOpenPermissions={onOpenPermissions} />
  </div></div></ThemeProvider></LocalizationProvider>)
  await expect.element(row()).toBeVisible()
  return onOpenPermissions
}
beforeEach(async () => {
  vi.clearAllMocks()
  native.os = 'ios'; native.kind = 'capacitor'; native.listeners.clear()
  native.check.mockResolvedValue({ display: 'denied' })
  native.open.mockResolvedValue({ status: true })
  await freshReplicaAccount('notification-settings-reader')
  await i18n.changeLanguage('zh-CN')
  await page.viewport(1180, 820)
  h = createReactHarness()
})
afterEach(() => h.cleanup())

it('opens the iOS app settings directly and refreshes the visible permission on resume without remounting', async () => {
  const openPermissions = await render()
  await page.screenshot({ path: '__screenshots__/ios-notifications-after-component.png' })
  await row().getByRole('button', { name: '打开系统设置', exact: true }).click()
  expect(native.open).toHaveBeenCalledExactlyOnceWith({ option: 'app' })
  expect(openPermissions).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
  native.check.mockResolvedValue({ display: 'granted' })
  await act(async () => { native.listeners.get('resume')!() })
  await expect.element(row()).not.toBeInTheDocument()
  expect(native.check.mock.calls.length).toBeGreaterThan(1)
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
  const openPermissions = await render()
  await row().getByRole('button', { name: '打开系统设置', exact: true }).click()
  await expect.element(row().getByRole('status')).toHaveTextContent('无法打开系统设置')
  expect(openPermissions).not.toHaveBeenCalled()
  expect(h.container.textContent).not.toContain('native failure')
})

it.each(['android', 'desktop'])('preserves the %s Device control route and label', async os => {
  native.os = os
  native.kind = os === 'desktop' ? 'electron' : 'capacitor'
  const openPermissions = await render()
  await row().getByRole('button', { name: '在「本机控制」中开启', exact: true }).click()
  expect(openPermissions).toHaveBeenCalledTimes(1)
  expect(native.open).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
})
