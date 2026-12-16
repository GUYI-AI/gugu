// Review (round 8): a login's sign-in is published holding the account's lock, the lock a logout or an uninstall decides
// and removes under: a login cannot appear between the logout's check (the old login still there) and its removal, so
// the removal never takes the new one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => ({ data: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => dir.data },
  safeStorage: { encryptString: (text: string) => Buffer.from(text), decryptString: (buffer: Buffer) => buffer.toString() },
}))
const { publishLogin } = await import('../../../../apps/desktop/electron/server/server-login')
const { changeSignInUnderLock, withServerSignInLock } = await import('../../../../apps/desktop/electron/server/desktop-account-control')
const { AccountInstanceLock } = await import('../../../../apps/desktop/electron/server/server-account-instance-lock')
const { removeStoredSession } = await import('../../../../apps/desktop/electron/server/server-layout')

afterEach(() => { if (dir.data) fs.rmSync(path.dirname(dir.data), { recursive: true, force: true }) })
const session = () => path.join(dir.data, 'server-session.enc')
const stored = () => fs.existsSync(session()) ? JSON.parse(fs.readFileSync(session(), 'utf8')).refreshToken as string : null

it('publishes no login between a logout\'s check and its removal', () => {
  dir.data = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'login-lock-')), 'data')
  fs.mkdirSync(dir.data)
  expect(publishLogin(dir.data, { accessToken: 'a-old', refreshToken: 'old' })).toBe(true)
  let raced: unknown = null
  const removed = changeSignInUnderLock(dir.data, new AccountInstanceLock(), () => {
    const decided = stored() === 'old'
    // Another process logging in now, while the logout holds the lock it decided under.
    try { publishLogin(dir.data, { accessToken: 'a-new', refreshToken: 'new' }) } catch (error) { raced = error }
    return decided
  }, () => removeStoredSession(dir.data))
  expect(removed).toBe(true)
  expect(String(raced)).toContain('The account is running')
  expect(stored()).toBeNull()
  // Signed out now: the next login publishes; one more while signed in writes nothing.
  expect(publishLogin(dir.data, { accessToken: 'a-new', refreshToken: 'new' })).toBe(true)
  expect(publishLogin(dir.data, { accessToken: 'a-third', refreshToken: 'third' })).toBe(false)
  expect(stored()).toBe('new')
})

// Review (round 9): the account's own lock lives in its directory and moves with it. Two logins of different accounts:
// A has checked and is about to write when B chooses its directory (retiring A's, starting another) and publishes.
// Choosing, checking and publishing are one step under the server's sign-in lock, kept in the server home: B is
// refused while A is in it, and A's sign-in lands in A's own directory.
it('lets no other login move the account directory between a login\'s check and its write', async () => {
  const { signInServerAccount } = await import('../../../../apps/desktop/electron/server/server-login')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'login-home-'))
  dir.data = path.join(home, 'account', 'data')
  vi.stubEnv('GUGU_SERVER_HOME', home)
  const session = path.join(home, 'account', 'data', 'server-session.enc')
  const lines: string[] = []
  let raced: Promise<number | null> | null = null
  let removal: Promise<unknown> | null = null
  const rename = fs.renameSync.bind(fs)
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    // A about to publish (its last step): B logs in now, as another process would.
    if (to === session && raced === null) {
      raced = signInServerAccount((line) => lines.push(line), { accessToken: 'b', refreshToken: 'b-login' }, 'account-b', null, false, null)
      // A logout's or an uninstall's removal takes the same lock: refused too.
      removal = withServerSignInLock(home, new AccountInstanceLock(), () => 'removed')
    }
    rename(from, to)
  })
  try {
    await expect(signInServerAccount(() => {}, { accessToken: 'a', refreshToken: 'a-login' }, 'account-a', null, false, null)).resolves.toBeNull()
    await expect(raced).resolves.toBe(1)
    await expect(removal).rejects.toThrow('under way')
    expect(lines.join('\n')).toContain('under way')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'account', 'account.json'), 'utf8')).userId).toBe('account-a')
    expect(JSON.parse(fs.readFileSync(session, 'utf8')).refreshToken).toBe('a-login')
    expect(fs.existsSync(path.join(home, 'retired'))).toBe(false)
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
