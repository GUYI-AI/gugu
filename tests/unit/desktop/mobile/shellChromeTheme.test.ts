// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { startShellChromeTone } from '../../../../apps/desktop/src/platform/capacitorShellChrome'
import { hydrateHostTheme, readThemePreference, startHostThemeSystemSync, toggleHostTheme, writeThemePreference } from '../../../../apps/desktop/src/session/renderer/lib/theme/host-theme'

const syncTone = vi.hoisted(() => vi.fn<(pair: { tone: string; preference: string }) => Promise<void>>().mockResolvedValue(undefined))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'ios' },
  registerPlugin: () => ({ syncTone }),
}))

beforeAll(startShellChromeTone)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem('app-theme')
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.themePreference
})

it.each(['dark', 'system'] as const)('a refused change from %s never publishes light to the page or bars', async preference => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  localStorage.setItem('app-theme', preference)
  hydrateHostTheme()
  await Promise.resolve() // let the page's MutationObserver notify the native bridge
  expect(syncTone).toHaveBeenLastCalledWith({ tone: 'dark', preference })
  syncTone.mockClear()
  const write = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })

  const result = writeThemePreference('light')
  await Promise.resolve()
  expect(write).toHaveBeenCalledWith('app-theme', 'light')
  expect(localStorage.getItem('app-theme')).toBe(preference)
  expect(readThemePreference()).toBe(preference)
  expect.soft(document.documentElement.dataset).toMatchObject({ theme: 'dark', themePreference: preference })
  expect(syncTone.mock.calls).toEqual([[{ tone: 'dark', preference }]])
  expect.soft(result).toBe('dark')
  expect(toggleHostTheme()).toBe('emdark')
})

it('publishes the applied pair even when only the preference changes', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  hydrateHostTheme()
  await Promise.resolve()
  syncTone.mockClear()
  writeThemePreference('dark')
  await Promise.resolve()
  writeThemePreference('system')
  await Promise.resolve()
  expect(syncTone.mock.calls.map(([pair]) => pair)).toEqual([
    { tone: 'dark', preference: 'dark' },
    { tone: 'dark', preference: 'system' },
  ])
})

it.each([
  ['dark', 'dark', 'light'],
  ['light', 'light', 'dark'],
  ['system', 'dark', 'light'],
  ['system', 'light', 'dark'],
] as const)('keeps %s (%s) when the next write to %s fails in the same turn', async (preference, tone, opposite) => {
  const media = Object.assign(new window.EventTarget(), { matches: tone === 'dark' })
  vi.stubGlobal('matchMedia', () => media)
  onTestFinished(startHostThemeSystemSync())
  localStorage.setItem('app-theme', opposite)
  hydrateHostTheme()
  await Promise.resolve()
  syncTone.mockClear()

  const write = vi.spyOn(window.localStorage, 'setItem')
  writeThemePreference(preference)
  write.mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError') })
  writeThemePreference(opposite)
  await Promise.resolve() // both writes share one MutationObserver delivery
  expect(write.mock.calls).toEqual([['app-theme', preference], ['app-theme', opposite]])
  expect(localStorage.getItem('app-theme')).toBe(preference)
  expect(document.documentElement.dataset).toMatchObject({ theme: tone, themePreference: preference })
  expect(syncTone.mock.calls).toEqual([[{ tone, preference }]])

  media.matches = !media.matches
  media.dispatchEvent(new window.Event('change'))
  await Promise.resolve()
  const followsSystem = preference === 'system'
  const theme = followsSystem ? opposite : tone
  expect(localStorage.getItem('app-theme')).toBe(preference)
  expect(document.documentElement.dataset).toMatchObject({ theme, themePreference: preference })
  expect(syncTone).toHaveBeenCalledTimes(followsSystem ? 2 : 1)
  expect(syncTone).toHaveBeenLastCalledWith({ tone: theme, preference })
})
