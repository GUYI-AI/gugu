import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// What the desktop window is drawn in, as each process of the same main reads it: the window from its own records, an
// account's process from what the window told it, a Gugu server (no window) not at all.
const { nativeTheme } = vi.hoisted(() => ({ nativeTheme: { shouldUseDarkColors: false } }))
vi.mock('electron', () => ({ nativeTheme, app: {}, BrowserWindow: { getAllWindows: () => [] }, dialog: {} }))
const { devicePreferences } = vi.hoisted(() => ({ devicePreferences: { theme: 'dark' as string } }))
vi.mock('@main/core/settings/device-preferences', () => ({ devicePreferencesNow: () => devicePreferences }))
vi.mock('@main/core/settings/device-preferences-record', () => ({ devicePreferencesHere: () => process.env.GUGU_SERVER_MODE !== '1' }))

beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.unstubAllEnvs() })

async function started() {
  const { takeWindowAppearance } = await import('../../../../apps/desktop/electron/foundation/window-appearance')
  const { getTerminalColorEnv } = await import('../../../../apps/desktop/electron/session/main/core/pty/terminal-color-scheme')
  const { createMainWindowPresentation } = await import('../../../../apps/desktop/electron/main-window-presentation')
  const { app } = await import('../../../../apps/desktop/electron/server/server-electron-shim')
  const { readWindowTone } = createMainWindowPresentation({ readAppState: () => ({}) } as never)
  return { takeWindowAppearance, read: async () => ({ ...(await getTerminalColorEnv()), tone: readWindowTone(), languages: app.getPreferredSystemLanguages() }) }
}

it('an account process has its window\'s language and tone, whatever its own environment says, and follows a change', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1'); vi.stubEnv('LANG', 'zh_CN.UTF-8')
  const { takeWindowAppearance, read } = await started()
  takeWindowAppearance({ locale: 'en-US', dark: true })
  expect(await read()).toEqual({ COLORFGBG: '15;0', tone: 'dark', languages: ['en-US'] })
  takeWindowAppearance({ locale: 'zh-CN', dark: false })
  expect(await read()).toEqual({ COLORFGBG: '0;15', tone: 'light', languages: ['zh-CN'] })
})

it('a Gugu server names no terminal tone and keeps its own language', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1'); vi.stubEnv('LANG', 'en_US.UTF-8')
  expect(await (await started()).read()).toEqual({ tone: 'light', languages: ['en-US'] })
})

it('the window reads its own theme', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '')
  expect(await (await started()).read()).toMatchObject({ COLORFGBG: '15;0' })
})

it('refuses a window that does not say what it is drawn in', async () => {
  const { takeWindowAppearance } = await started()
  for (const said of [undefined, {}, { locale: 'fr-FR', dark: true }, { locale: 'en-US' }]) expect(() => takeWindowAppearance(said)).toThrow('did not say')
})
