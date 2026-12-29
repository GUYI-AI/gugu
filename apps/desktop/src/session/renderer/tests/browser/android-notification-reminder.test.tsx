import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { NoticeHost } from '@/components/NoticeHost'
import { i18n } from '@/i18n'
import { dismissNotice } from '@/lib/notices'
import { useAndroidNotificationReminder } from '@/lib/useAndroidNotificationReminder'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

const openSettings = vi.hoisted(() => vi.fn(async () => {}))
const tidy = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/platform', async original => {
  const { platform, ...rest } = await original<typeof import('@/platform')>()
  return { ...rest, platform: { ...platform, androidNotificationSettings: { read: async () => ({ enabled: true, importance: 2 }), open: openSettings, tidy } } }
})
vi.mock('@/lib/devicePreferences', async original => ({
  ...await original<object>(),
  useDevicePreferences: () => ({ chatMessages: true, chatSound: true }),
}))
vi.mock('@/lib/onScreenChat', async original => ({ ...await original<object>(), useAppActive: () => true }))

function Reminder() {
  useAndroidNotificationReminder(true)
  return null
}

let harness: ReturnType<typeof createReactHarness>
const previousTheme = readThemePreference()
const previousScale = document.documentElement.style.getPropertyValue('--text-scale')
afterEach(() => {
  dismissNotice('android-chat-notification-settings')
  harness?.cleanup()
  writeThemePreference(previousTheme)
  document.documentElement.style.setProperty('--text-scale', previousScale)
})

it.each([
  ['light', 'en-US', 1.25], ['dark', 'en-US', 1.25],
  ['light', 'zh-CN', 1], ['dark', 'zh-CN', 1],
] as const)('%s %s shows the full Android warning under a short heading', async (theme, locale, scale) => {
  await page.viewport(375, 812)
  await i18n.changeLanguage(locale)
  writeThemePreference(theme)
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  await harness.render(<NoticeHost />)
  await harness.render(<><NoticeHost /><Reminder /></>)
  const toast = () => document.querySelector<HTMLElement>('[data-sonner-toast]')
  await until('the Android reminder is mounted', () => !!toast()?.getBoundingClientRect().height)
  const title = toast()!.querySelector<HTMLElement>('[data-title]')!
  const description = toast()!.querySelector<HTMLElement>('[data-description]')
  const phase = import.meta.env.VITE_Q_CAPTURE
  if (phase) await page.screenshot({ path: `__screenshots__/Q704-${locale}-${theme}-${phase}.png`, animations: 'disabled' })
  expect(title.textContent).toBe(i18n.t('settings.general.notifications', { ns: 'main' }))
  expect(description?.textContent).toBe(i18n.t('settings.general.notificationsAndroidChannelQuiet', { ns: 'main' }))
  expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
  expect(description!.scrollWidth).toBeLessThanOrEqual(description!.clientWidth + 1)
})
