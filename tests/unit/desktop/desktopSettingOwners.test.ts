// @vitest-environment jsdom
// Who keeps a setting on the desktop: this computer's preferences are the window's file, asked over its own channels, so
// neither the account's settings read at startup nor its process can replace or refuse them; the account's settings that
// take effect in the window (shortcuts, web pages) are told to it by the page, another account's included.
import { beforeEach, expect, it, vi } from 'vitest'
import { DEVICE_PREFERENCES_FACTORY, type DevicePreferences } from '../../../apps/desktop/shared/device-preferences'

const settled = () => new Promise((resolve) => setTimeout(resolve))
const dark: DevicePreferences = { ...DEVICE_PREFERENCES_FACTORY, theme: 'dark', locale: 'zh-CN', chatSound: false }
type Answer = (...args: unknown[]) => unknown

function desktop(answers: Record<string, Answer>, devicePreferences: DevicePreferences | null = dark) {
  localStorage.clear()
  vi.resetModules()
  const calls: [string, ...unknown[]][] = []
  const invoke = async (channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args])
    if (!answers[channel]) throw new Error(`no answer for ${channel}`)
    return answers[channel](...args)
  }
  vi.stubGlobal('guguFirstFrame', { devicePreferences })
  vi.stubGlobal('electronAPI', { invoke, eventOn: () => () => {}, eventSend: () => {} })
  return { calls, of: (channel: string) => calls.filter(([name]) => name === channel).map(([, value]) => value) }
}
const meta = (value: unknown) => ({ value, defaults: value, overrides: {} })
beforeEach(() => { vi.unstubAllGlobals() })

it('the account\'s settings read at startup leave this computer\'s preferences as they are; a change goes to the window', async () => {
  // An account process of an earlier build still answers the key, with the factory values.
  const { of, calls } = desktop({ 'appSettings.getAll': () => ({ devicePreferences: meta(DEVICE_PREFERENCES_FACTORY) }), 'device-preferences:write': (next) => next })
  const { readDevicePreferences, writeDevicePreferences } = await import('../../../apps/desktop/src/lib/devicePreferences')
  const { prefetchAllAppSettings } = await import('../../../apps/desktop/src/session/renderer/features/settings/app-settings-client')
  const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
  publishRendererSession('SIGNED_IN', { user: { id: 'a' } } as never)
  await prefetchAllAppSettings()
  expect(readDevicePreferences()).toEqual(dark)
  writeDevicePreferences({ sidebarTint: true })
  await settled()
  expect(of('device-preferences:write')).toEqual([{ ...dark, sidebarTint: true }])
  expect(calls.map(([channel]) => channel)).not.toContain('appSettings.update')
})

it('a refused write shows what is stored again, but never over a later choice', async () => {
  let refuse = true
  desktop({ 'device-preferences:write': (next) => { if (refuse) throw new Error('disk full'); return next }, 'device-preferences:read': () => dark })
  const { readDevicePreferences, writeDevicePreferences } = await import('../../../apps/desktop/src/lib/devicePreferences')
  writeDevicePreferences({ theme: 'light' })
  await settled()
  expect(readDevicePreferences().theme).toBe('dark')
  writeDevicePreferences({ theme: 'light' })
  refuse = false
  writeDevicePreferences({ theme: 'system' })
  await settled()
  expect(readDevicePreferences().theme).toBe('system')
})

it('with nothing handed over at the first frame, the stored preferences are read', async () => {
  let answer!: (stored: DevicePreferences) => void
  desktop({ 'device-preferences:read': () => new Promise((resolve) => { answer = resolve }) }, null)
  const { readDevicePreferences } = await import('../../../apps/desktop/src/lib/devicePreferences')
  expect(readDevicePreferences()).toEqual(DEVICE_PREFERENCES_FACTORY)
  answer(dark)
  await settled()
  expect(readDevicePreferences()).toEqual(dark)
})

it('the window is told the settings that take effect in it, on each change, and another account\'s once it is shown', async () => {
  const stored = [{ 'app.settings': 'Mod+J' }, { 'app.settings': 'Mod+K' }]
  const browser = { defaultProfileId: 'default', relaxCorsForLocalhost: true, profiles: [{ id: 'default', name: 'Default' }] }
  const { of } = desktop({ 'appSettings.getAll': () => ({ keyboard: meta(stored.shift()), browser: meta(browser) }), 'window:account-settings': () => undefined })
  const client = await import('../../../apps/desktop/src/session/renderer/features/settings/app-settings-client')
  const { tellWindowSettings } = await import('../../../apps/desktop/src/session/renderer/features/settings/tell-window-settings')
  const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
  publishRendererSession('SIGNED_IN', { user: { id: 'a' } } as never)
  tellWindowSettings()
  await client.prefetchAllAppSettings()
  expect(of('window:account-settings')).toEqual([{ keyboard: { 'app.settings': 'Mod+J' } }, { browser }])
  await client.prefetchAllAppSettings()
  client.setAppSettingsValueInCache('keyboard', { 'app.settings': 'Mod+L' } as never)
  publishRendererSession('SIGNED_IN', { user: { id: 'b' } } as never)
  await client.prefetchAllAppSettings()
  expect(of('window:account-settings').slice(2)).toEqual([{ keyboard: { 'app.settings': 'Mod+L' } }, { keyboard: { 'app.settings': 'Mod+K' } }])
})
