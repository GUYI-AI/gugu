import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' } }))
vi.mock('../../../../apps/desktop/electron/session/main/db/client', () => ({
  db: new Proxy({}, { get: () => { throw new Error('the session database was opened') } }),
}))

afterEach(() => { vi.unstubAllEnvs() })

// A window whose accounts run in their own processes opens no session database (one database, one process): its
// machine record starts empty instead of adopting an older copy out of an account's database.
it('adopts nothing from a session database in a window whose accounts run in their own processes', async () => {
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1')
  vi.stubEnv('GUGU_SERVER_MODE', '')
  const { adoptRows } = await import('../../../../apps/desktop/electron/session/main/db/machine-record')
  const { appSettings } = await import('../../../../apps/desktop/electron/session/main/db/schema')
  const adoption = adoptRows(appSettings, 'app_settings', { theme: 'theme' })
  expect(adoption.found).toEqual({})
  adoption.remove()
})
