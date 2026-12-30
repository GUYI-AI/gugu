import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let userData: string
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('../../../../apps/desktop/electron/session/main/db/client', () => ({
  db: new Proxy({}, { get: () => { throw new Error('the session database was opened') } }),
}))

beforeEach(() => {
  userData = mkdtempSync(path.join(tmpdir(), 'machine-record-'))
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1')
  vi.stubEnv('GUGU_SERVER_MODE', '')
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(userData, { recursive: true, force: true }) })

async function adopt() {
  const { adoptRows } = await import('../../../../apps/desktop/electron/session/main/db/machine-record')
  const { appSettings } = await import('../../../../apps/desktop/electron/session/main/db/schema')
  return adoptRows<{ theme: unknown; moved: unknown }>(appSettings, 'app_settings', { devicePreferences: 'theme', 'migration.x': 'moved' })
}

// A window whose accounts run in their own processes opens no account's session database (one database, one process).
// A computer upgraded from before #5726 kept its device preferences in the database all its accounts shared at
// userData's root: that one is still the window's until it is split, and the window adopts from it, read-only.
it('adopts from the shared database at userData\'s root, read-only, and opens no account\'s database', async () => {
  const shared = new Database(path.join(userData, 'gugu4.db'))
  shared.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  shared.prepare('INSERT INTO app_settings VALUES (?, ?), (?, ?), (?, ?)').run('devicePreferences', '{"theme":"dark"}', 'migration.x', '2026-12-01T00:00:00Z', 'other', '1')
  shared.close()
  const adoption = await adopt()
  expect(adoption.found).toEqual({ theme: { theme: 'dark' }, moved: '2026-12-01T00:00:00Z' })
  adoption.remove()
  const after = new Database(path.join(userData, 'gugu4.db'), { readonly: true })
  expect(after.prepare('SELECT count(*) AS n FROM app_settings').get()).toEqual({ n: 3 })
  after.close()
})

it('adopts nothing once the shared database is split, nor from an account\'s database', async () => {
  mkdirSync(path.join(userData, 'accounts', 'acct-a'), { recursive: true })
  const account = new Database(path.join(userData, 'accounts', 'acct-a', 'gugu4.db'))
  account.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  account.prepare('INSERT INTO app_settings VALUES (?, ?)').run('devicePreferences', '{"theme":"dark"}')
  account.close()
  const adoption = await adopt()
  expect(adoption.found).toEqual({})
})

it('does not adopt preferences from a database recreated by an older desktop after the split', async () => {
  mkdirSync(path.join(userData, 'legacy-session-data'))
  const older = new Database(path.join(userData, 'gugu4.db'))
  older.exec("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO app_settings VALUES ('devicePreferences', 'true')")
  older.close()
  expect((await adopt()).found).toEqual({})
})
