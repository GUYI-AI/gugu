// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { startShellChromeTone } from '../../../../apps/desktop/src/platform/capacitorShellChrome'
import { hydrateHostTheme, readThemePreference, toggleHostTheme, writeThemePreference } from '../../../../apps/desktop/src/session/renderer/lib/theme/host-theme'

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
  for (const [pair] of syncTone.mock.calls) expect.soft(pair).toEqual({ tone: 'dark', preference })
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
