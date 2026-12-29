// Before the page signs anyone in, the window's first start keeps which account this computer was used by, once, for the
// account that later claims Claude's sign-in in use (desktop-startup-maintenance.ts @@@claude-last-account).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let home = ''
vi.mock('electron', () => ({ app: { requestSingleInstanceLock: () => true, getPath: () => path.join(home, 'userData'), quit: () => {} } }))
beforeEach(() => { home = mkdtempSync(path.join(tmpdir(), 'claude-last-')); vi.stubEnv('GUGU_HOME', home) })
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

const kept = () => path.join(home, 'agent-homes', 'claude', 'live-account.json')
const signedIn = (account: string) => writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ user_id: account }))
const start = async () => (await import('../../../../apps/desktop/electron/desktop-startup-maintenance')).acquireDesktopInstance(false)

it('keeps the account signed in at the first start, and no later one', async () => {
  mkdirSync(path.dirname(kept()), { recursive: true })
  signedIn('A')
  await start()
  signedIn('B')
  await start()
  expect(JSON.parse(readFileSync(kept(), 'utf8'))).toEqual({ lastAccount: 'A' })
})

it('keeps none when nobody is signed in, and nothing where Claude never ran', async () => {
  await start()
  expect(existsSync(kept())).toBe(false)
  mkdirSync(path.dirname(kept()), { recursive: true })
  await start()
  expect(JSON.parse(readFileSync(kept(), 'utf8'))).toEqual({ lastAccount: '' })
})

it('leaves the record of whose sign-in is in use as it is', async () => {
  mkdirSync(path.dirname(kept()), { recursive: true })
  writeFileSync(kept(), '{"account":"A","connectionId":"native","identity":"ann"}')
  signedIn('B')
  await start()
  expect(readFileSync(kept(), 'utf8')).toContain('"account":"A"')
})

it('starts all the same when it cannot be kept', async () => {
  mkdirSync(path.dirname(kept()), { recursive: true })
  // A link to where nothing can be written: the write fails, for root too.
  symlinkSync(path.join(home, 'missing', 'live-account.json'), kept())
  signedIn('A')
  expect(await start()).toBe(true)
  expect(existsSync(kept())).toBe(false)
})

// Which accounts get what the window kept (window-data-carry.ts) is settled at the same moment.
it('keeps the accounts this computer has at the first start with account processes, and no later ones', async () => {
  const [A, B, C] = ['a', 'b', 'c'].map(letter => `${letter.repeat(8)}-0000-4000-8000-000000000000`) as [string, string, string]
  const before = path.join(home, 'userData', 'accounts-before.json')
  for (const id of [A, B]) {
    mkdirSync(path.join(home, 'userData', 'accounts', id), { recursive: true })
    writeFileSync(path.join(home, 'userData', 'accounts', id, 'gugu4.db'), '')
  }
  signedIn(B)
  await start()
  expect(existsSync(before)).toBe(false)
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1')
  await start()
  signedIn(C)
  await start()
  expect(JSON.parse(readFileSync(before, 'utf8'))).toEqual({ accounts: [A, B], since: null, signedIn: B })
})
