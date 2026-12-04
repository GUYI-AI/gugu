// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GeneralSection } from '@/components/settings/GeneralSection'
import { i18n, LocalizationProvider } from '@/i18n'
import '@/i18n/registerMainCatalog'
import { ThemeProvider } from '@/store/theme'
import type { AppPlatform, SystemPermissionState } from '@/platform/types'
import { createReactHarness } from '../../../support/testHarness'
import { readDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences'

const host = vi.hoisted(() => {
  const permission: { value: SystemPermissionState } = { value: 'blocked' }
  return {
    permission,
    refresh: vi.fn(),
    showNotification: vi.fn<AppPlatform['showNotification']>().mockResolvedValue({ error: 'Native notification refusal' }),
  }
})

vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>()
  return {
    ...actual,
    platform: {
      ...actual.platform,
      kind: 'electron',
      capabilities: { ...actual.platform.capabilities, notifications: true, agentRuntime: false, badge: false },
      systemPermissions: ['notifications'],
      androidNotificationSettings: undefined,
      showNotification: host.showNotification,
    },
  }
})
vi.mock('@/lib/systemPermissions', () => ({
  useSystemPermissionStates: () => ({
    states: { notifications: host.permission.value },
    refresh: host.refresh,
  }),
}))

const blockedRow = '[data-testid="settings-notifications-blocked"]'
let harness: ReturnType<typeof createReactHarness>

beforeEach(async () => {
  host.permission.value = 'blocked'
  host.refresh.mockClear()
  host.showNotification.mockClear()
  await i18n.changeLanguage('en-US')
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

const openSettings = (onOpenPermissions = vi.fn()) => harness.render(
  <LocalizationProvider><ThemeProvider><GeneralSection onOpenPermissions={onOpenPermissions} /></ThemeProvider></LocalizationProvider>,
)

it('routes a blocked notification to Device control and refreshes after a test refusal', async () => {
  const openPermissions = vi.fn()
  await openSettings(openPermissions)
  const shortcut = harness.container.querySelector<HTMLButtonElement>(`${blockedRow} button`)
  expect(shortcut?.textContent).toBe('Turn on in Device control')
  await act(async () => { shortcut?.click() })
  expect(openPermissions).toHaveBeenCalledTimes(1)

  const send = harness.container.querySelector<HTMLButtonElement>('button[aria-label="Send a test notification"]')
  expect(send).not.toBeNull()
  await act(async () => { send?.click() })
  expect(host.showNotification).toHaveBeenCalledWith(expect.objectContaining({ chatId: null }))
  expect(host.showNotification.mock.calls[0]?.[0]).not.toHaveProperty('silent')
  expect(host.refresh).toHaveBeenCalledTimes(1)
  expect(harness.container.querySelector('[role="status"]')?.textContent).toContain('Gugu does not have notification permission')
  expect(harness.container.textContent).not.toContain('Native notification refusal')
})

it('offers the test action without reporting an unreadable permission as blocked', async () => {
  host.permission.value = 'unreadable'
  await openSettings()
  expect(harness.container.querySelector(blockedRow)).toBeNull()
  expect(harness.container.querySelector('button[aria-label="Send a test notification"]')).not.toBeNull()
})

it('the group details entry switch reads and writes the shared device preference', async () => {
  writeDevicePreferences({ groupDetailsEntryHint: true })
  await openSettings()
  const toggle = harness.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Group details entry hints"]')
  expect(toggle?.getAttribute('aria-checked')).toBe('true')
  await act(async () => { toggle?.click() })
  expect(readDevicePreferences().groupDetailsEntryHint).toBe(false)
  expect(toggle?.getAttribute('aria-checked')).toBe('false')
  await act(async () => { toggle?.click() })
  expect(readDevicePreferences().groupDetailsEntryHint).toBe(true)
})
