import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { AccountInstanceLock } from '../../../../apps/desktop/electron/server/server-account-instance-lock'

// Review (round 12): two processes taking an account's lock at the same instant each hold SQLite's SHARED lock for a
// moment on the way in. Another contender's SHARED must not make the take fail: only a holder refuses it. Real lock
// file, real SQLite; the other contender is a second connection caught holding SHARED.
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

it('takes the lock while another contender is only on its way in, and refuses it once that one holds it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'account-lock-one-winner-'))
  dirs.push(dir)
  new DatabaseSync(path.join(dir, 'server-lock.sqlite')).close()
  const contender = new DatabaseSync(path.join(dir, 'server-lock.sqlite'), { timeout: 0 })
  contender.exec('BEGIN; SELECT count(*) FROM sqlite_master')
  const lock = new AccountInstanceLock()
  try {
    expect(lock.acquire(dir)).toBe(true)
    contender.exec('ROLLBACK')
    expect(() => contender.exec('BEGIN IMMEDIATE')).toThrow(/locked/)
    expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  } finally { lock.release(); contender.close() }
  expect(new AccountInstanceLock().acquire(dir)).toBe(true)
})
