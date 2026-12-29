import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SystemPermission } from '@/platform/types'
import { i18n } from '@/i18n'
import { SettingsPanel } from '@/components/SettingsPanel'
import { ServerLoginApproveHost } from '@/mobile/server-login/ServerLoginApproveHost'
import { decideServerLogin } from '@/mobile/server-login/serverLoginApproval'
import { SERVER_LOGIN_APPROVE_EVENT } from '@/lib/inAppLinks'
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext'
import { waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/styles/tokens.css'
import '@renderer/lib/stores/app-state'

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture',
}))
vi.mock('@/platform', async original => {
  const { platform, ...other } = await original<typeof import('@/platform')>()
  const systemPermissions: SystemPermission[] = ['notifications', 'batteryOptimization', 'camera', 'microphone']
  return { ...other, platform: { ...platform, kind: 'capacitor', systemPermissions, capabilities: {
    ...platform.capabilities, phoneDevice: true, phoneAgentHost: true, calendarSettings: false,
  }, checkSystemPermission: async () => 'prompt', subscribeAppForeground: () => () => {} } }
})
vi.mock('@/mobile/phone-device/phoneDeviceRuntime', async original => {
  const actual = await original<typeof import('@/mobile/phone-device/phoneDeviceRuntime')>()
  const { replica } = await import('@/lib/replica')
  const os = { runtime: { calendar: 'prompt', contacts: 'prompt', location: 'prompt', coarseLocation: 'prompt' },
    special: { notification_listener: false, dnd_access: false, location_enabled: false, background_location: false, alarm_app: true, foreground: true },
    health: { supported: true, granted_types: [], background_supported: false, background_granted: false },
    data: { supported: true, sms: false, audio: false, images: false, videos: false, selected: false } } as const
  return { ...actual, usePhoneDevice: () => ({ host: null, link: { state: 'off' } }),
    phoneOsState: replica({ name: 'phone2694-fixture-permissions', scope: 'account', read: async () => os }) }
})
vi.mock('@/mobile/local-agent/nativeAgent', async original => {
  const actual = await original<typeof import('@/mobile/local-agent/nativeAgent')>()
  return { ...actual, phoneAgentAvailable: () => true, nativeAgent: {
    recordingSync: async () => ({ supported: true, configured: false, enabled: false, permission: false, notifications: true, folder: 'Call Recordings' }),
  } }
})
vi.mock('@/mobile/server-login/serverLoginApproval', () => ({
  readServerLoginRequest: async () => ({
    code: '28 63 91', state: 'pending', machine: { hostname: 'Mac Studio', user: 'fixture', platform: 'darwin', arch: 'arm64' }, requesterIp: '192.0.2.16',
  }),
  decideServerLogin: vi.fn(() => { throw new Error('A capture must never decide a sign-in') }),
}))

const device = (id: string, label: string, platform: string, online: boolean, current = false): Device => ({
  device_id: id, label, hostname: id, platform, is_online: online, is_current_device: current,
  status: online ? 'online' : 'offline', last_seen_at: new Date(Date.now() - (online ? 0 : 35 * 86_400_000)).toISOString(),
  capabilities: { host_kind: current ? 'phone' : 'desktop', terminals: [], runtimes: [] },
})
// F61: four active machines and one 35-day-old offline machine, grouped as five in all.
// On the Android capture harness, provide the same five rows to the read-only gugu_devices response.
const desktop = device('studio', 'Mac Studio', 'darwin', true)
const devicesContext: DevicesContextValue = {
  devices: [desktop, device('mini', 'Mac mini', 'darwin', true), device('desktop', '你的咕咕', 'darwin', true), device('offline', '离线电脑', 'darwin', false)],
  phones: [device('pixel', 'Pixel 6', 'android', true, true)],
  loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [],
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await page.viewport(348, 694)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-root', '')
  document.documentElement.setAttribute('data-phone-shell', '')
  vi.stubGlobal('__APP_VERSION__', 'fixture')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex'
})
afterEach(() => {
  harness.cleanup()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-phone-root')
  document.documentElement.removeAttribute('data-phone-shell')
  vi.unstubAllGlobals()
})

async function capture(id: string) {
  if (!import.meta.env.VITE_PHONE_2694_D_CAPTURE) return
  await document.fonts.ready
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  await page.screenshot({ path: `__screenshots__/phone-2694-D/${id}.png`, animations: 'disabled' })
}

it.each([
  ['F59', 'permissions', 'phone-permissions-list'],
  ['F61', 'devices', 'settings-devices-pane'],
  ['F63', 'phone', 'settings-phone-device-actions'],
] as const)('uses the real settings entry, native-reading fixtures and device rows for %s', async (flow, section, target) => {
  await renderWithAppProviders(harness, <DevicesContext.Provider value={devicesContext}>
    <SettingsPanel mobile inline />
  </DevicesContext.Provider>)
  await page.getByTestId(`settings-nav-${section}`).click()
  const content = page.getByTestId(target)
  await expect.element(content).toBeVisible()
  if (flow === 'F59') {
    // Notifications and the battery exemption are on the phone's Notifications page, not this list.
    const camera = page.getByTestId('phone-device-system-camera')
    await expect.element(camera).not.toHaveTextContent('…')
    const row = camera.element()
    const title = row.querySelector('.gg-settings-row-title')!
    const value = row.querySelector('.gg-settings-row-value')!
    expect(getComputedStyle(title).fontSize).toBe('15px')
    expect(getComputedStyle(value).fontSize).toBe('12px')
    expect(Math.abs(title.getBoundingClientRect().top - value.getBoundingClientRect().top)).toBeLessThanOrEqual(2)
  }
  if (flow === 'F61') {
    const phoneName = page.getByText('Pixel 6', { exact: true })
    await expect.element(phoneName).toBeVisible()
    const phoneRow = phoneName.element().closest('.gg-device-summary')!
    const phoneMeta = phoneRow.querySelector('[data-testid="settings-device-kind"]')!
    expect(phoneMeta.getBoundingClientRect().left).toBeCloseTo(phoneRow.getBoundingClientRect().left, 0)
    expect(phoneMeta.getBoundingClientRect().top - phoneRow.getBoundingClientRect().top).toBeCloseTo(48, 0)
    await expect.element(page.getByText('Mac Studio', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Mac mini', { exact: true })).toBeVisible()
    await expect.element(page.getByText('你的咕咕', { exact: true })).toBeVisible()
    const all = i18n.t('devices.filter.all', { ns: 'settings', n: 5 })
    const selected = page.getByRole('tab', { name: all })
    await expect.element(selected).toHaveAttribute('aria-selected', 'true')
    const selectedStyle = getComputedStyle(selected.element())
    expect(selectedStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    expect([selectedStyle.fontSize, selectedStyle.lineHeight]).toEqual(['12px', '16px'])
    const search = page.getByTestId('settings-devices-search').element()
    const searchField = search.closest("[data-slot='search-field']")!
    expect(searchField.getBoundingClientRect().height).toBe(44)
    expect(getComputedStyle(searchField).backgroundColor).toBe('rgb(245, 245, 245)')
    await expect.element(page.getByTestId('settings-devices-footer')).toHaveTextContent(i18n.t('devices.empty.hint', { ns: 'settings' }))
    await expect.element(page.getByTestId('device-long-offline-toggle')).toHaveAttribute('aria-expanded', 'false')
  }
  // F63 models an eligible local Debug runtime. Beta continues to hide this section.
  if (flow === 'F63') {
    const folder = page.getByTestId('phone-recording-folder')
    await expect.element(folder).toHaveTextContent('Call Recordings')
    await expect.element(folder).toHaveAttribute('aria-haspopup', 'dialog')
    expect(getComputedStyle(folder.element()).fontWeight).toBe('400')
    expect(getComputedStyle(folder.element().querySelector('svg')!).display).toBe('none')
    const host = page.getByTestId('phone-host-status').element()
    expect(host.closest('.gg-settings-row-control')).not.toBeNull()
    const hostHint = content.element().querySelector('.gg-phone-recording-choice')!.previousElementSibling!
    expect(hostHint.matches('.gg-settings-note')).toBe(true)
    expect(hostHint.getBoundingClientRect().bottom).toBeLessThanOrEqual(folder.element().getBoundingClientRect().top)
  }
  await capture(flow)
  if (flow === 'F61') {
    await page.getByTestId('device-long-offline-toggle').click()
    await expect.element(page.getByText('离线电脑', { exact: true })).toBeVisible()
  }
})

it.each([
  [320, 'zh-CN'], [348, 'zh-CN'],
  [320, 'en-US'], [348, 'en-US'],
] as const)('lays out the F61 wrapped device summary without overlap at %i px, %s and 150%% text', async (width, locale) => {
  await page.viewport(width, 694)
  await i18n.changeLanguage(locale)
  const rootStyle = document.documentElement.style
  const previousScale = rootStyle.getPropertyValue('--text-scale')
  const previousPriority = rootStyle.getPropertyPriority('--text-scale')
  const longName = locale === 'zh-CN' ? '用于布局验收的特别长设备名称用来确认系统说明不会覆盖多行设备名称'
    : 'Extraordinarily long device name for checking that system metadata follows the wrapped title and status'
  const longDevice = { ...device('long-fixture', longName, 'darwin', false), last_seen_at: new Date(Date.now() - 3_600_000).toISOString() }
  try {
    rootStyle.setProperty('--text-scale', '1.5')
    await renderWithAppProviders(harness, <DevicesContext.Provider value={{ ...devicesContext, devices: [longDevice] }}>
      <SettingsPanel mobile inline />
    </DevicesContext.Provider>)
    await page.getByTestId('settings-nav-devices').click()
    await expect.element(page.getByText(longName, { exact: true })).toBeVisible()
    const row = document.getElementById('settings-device-row-long-fixture')!
    const summary = page.elementLocator(row.querySelector('[data-testid="settings-device-summary"]')!)
    await expect.element(summary).toBeVisible()
    const metadata = summary.getByTestId('settings-device-kind')
    await expect.element(metadata).toHaveTextContent('macOS')
    await document.fonts.ready
    const title = summary.element().querySelector('strong')!
    const status = summary.element().querySelector('.gg-recovery-status')!
    const titleBox = title.getBoundingClientRect()
    const statusBox = status.getBoundingClientRect()
    const metaBox = metadata.element().getBoundingClientRect()
    const rowBox = summary.element().getBoundingClientRect()
    expect(title.textContent).toBe(longName)
    expect(titleBox.height).toBeGreaterThan(Number.parseFloat(getComputedStyle(title).lineHeight))
    expect(metaBox.top).toBeGreaterThanOrEqual(Math.max(titleBox.bottom, statusBox.bottom) - 0.5)
    expect(titleBox.right).toBeLessThanOrEqual(statusBox.left + 0.5)
    expect(metaBox.left).toBeCloseTo(rowBox.left, 0)
    expect(metaBox.bottom).toBeLessThanOrEqual(rowBox.bottom + 0.5)
    const metaText = document.createRange()
    metaText.selectNodeContents(metadata.element())
    const metadataInk = Array.from(metaText.getClientRects())
    expect(metadataInk.length).toBeGreaterThan(0)
    for (const ink of metadataInk) {
      expect(ink.left).toBeGreaterThanOrEqual(Math.max(rowBox.left, 0) - 0.5)
      expect(ink.right).toBeLessThanOrEqual(Math.min(rowBox.right, innerWidth) + 0.5)
    }
  } finally {
    if (previousScale) rootStyle.setProperty('--text-scale', previousScale, previousPriority)
    else rootStyle.removeProperty('--text-scale')
  }
})

it('captures F67 on a simulated pending request without answering it', async () => {
  await renderWithAppProviders(harness, <ServerLoginApproveHost active onScanRoute={vi.fn()} />)
  const request = page.getByTestId('server-login-approve')
  await expect.element(request).not.toBeInTheDocument()
  await act(async () => window.dispatchEvent(new CustomEvent(SERVER_LOGIN_APPROVE_EVENT, {
    cancelable: true, detail: { code: 'fixture' },
  })))
  await expect.element(request).toHaveTextContent('Mac Studio')
  await expect.element(request).toHaveTextContent('28 63 91')
  const allow = page.getByTestId('server-login-approve-allow')
  await expect.element(allow).toBeEnabled()
  await vi.waitFor(() => expect(document.activeElement).toBe(request.element()))
  const panel = request.element() as HTMLElement
  await waitForEntranceSettled(panel)
  const popupBox = panel.getBoundingClientRect()
  expect(popupBox.left).toBeCloseTo(8, 0)
  const handleMark = request.element().querySelector('.gg-phone-sheet-drag-handle > span')!
  const handleBox = handleMark.getBoundingClientRect()
  expect([handleBox.width, handleBox.height]).toEqual([36, 4])
  expect(handleBox.top - (popupBox.top + panel.clientTop)).toBeCloseTo(12, 0)
  const title = request.element().querySelector('.gg-phone-bottom-sheet-title-row h2')!
  expect(getComputedStyle(title).fontSize).toBe('15px')
  expect(title.getBoundingClientRect().height).toBeGreaterThanOrEqual(40)
  const close = request.element().querySelector('.gg-phone-bottom-sheet-close')!
  expect(close.getBoundingClientRect().width).toBe(44)
  expect(close.querySelector('svg')!.getBoundingClientRect().width).toBe(22)
  expect(getComputedStyle(allow.element()).justifyContent).toBe('flex-start')
  await expect.element(request).toHaveTextContent('macOS · arm64')
  // The inline label uses the platform font's ink metrics. Its enclosing row starts at the layout edge.
  const systemRow = request.element().querySelector('.gg-phone-approve-details > div:first-child')!
  expect(systemRow.querySelector('dt')!.textContent).toBe('系统')
  expect(systemRow.getBoundingClientRect().height).toBe(16)
  expect(systemRow.getBoundingClientRect().top - title.getBoundingClientRect().top).toBeCloseTo(70, 0)
  await capture('F67')
  await page.elementLocator(close).click()
  await expect.element(request).not.toBeInTheDocument()
  expect(decideServerLogin).not.toHaveBeenCalled()
})
