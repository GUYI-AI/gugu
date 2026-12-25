import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The window's terminals are told its theme; a Gugu server has no window and tells none.
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: false } }))
vi.mock('@main/core/settings/device-preferences', () => ({ devicePreferencesNow: () => ({ theme: 'dark' }) }))
vi.mock('@main/core/settings/device-preferences-record', () => ({ devicePreferencesHere: () => process.env.GUGU_SERVER_MODE !== '1' }))

beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.unstubAllEnvs() })

const colorEnv = async () => (await import('../../../../apps/desktop/electron/session/main/core/pty/terminal-color-scheme')).getTerminalColorEnv()

it('the window reads its own theme', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '')
  expect(await colorEnv()).toEqual({ COLORFGBG: '15;0' })
})

it('a Gugu server names no terminal tone', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1')
  expect(await colorEnv()).toEqual({})
})
