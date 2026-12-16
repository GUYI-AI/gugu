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
const { changeSignInUnderLock } = await import('../../../../apps/desktop/electron/server/desktop-account-control')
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
