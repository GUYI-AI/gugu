import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireHomeLock } from '../../../../apps/desktop/electron/server/server-boot.cjs'

let home: string
let data: string
let lock: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-home-lock-'))
  data = path.join(home, 'data')
  fs.mkdirSync(data)
  lock = path.join(data, 'server.lock')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('leaves an occupied installation directory alone without creating lock candidates', () => {
  const holder = process.pid + 1
  fs.writeFileSync(lock, String(holder))
  const unchangedAt = fs.statSync(data).mtimeMs
  const alive = vi.fn(() => true)

  expect(acquireHomeLock(home, alive)).toBeNull()
  expect(alive).toHaveBeenCalledExactlyOnceWith(holder)
  expect(fs.readdirSync(data)).toEqual(['server.lock'])
  expect(fs.statSync(data).mtimeMs).toBe(unchangedAt)
  expect(fs.readFileSync(lock, 'utf8')).toBe(String(holder))
})

it('replaces a stale lock and releases its own proof and lock together', () => {
  const holder = process.pid + 1
  fs.writeFileSync(lock, String(holder))
  const alive = vi.fn(() => false)

  const release = acquireHomeLock(home, alive)
  expect(release).toBeTypeOf('function')
  expect(alive.mock.calls).toEqual([[holder], [holder]])
  expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.pid))
  expect(fs.readdirSync(data).sort()).toEqual([expect.stringMatching(/^\.server-lock-.*\.json$/), 'server.lock'])
  release?.()
  expect(fs.readdirSync(data)).toEqual([])
})

it.each(['', 'junk'])('replaces a lock a power loss left without a PID: %j', (left) => {
  fs.writeFileSync(lock, left)

  const release = acquireHomeLock(home)
  expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.pid))
  release?.()
  expect(fs.readdirSync(data)).toEqual([])
})

it.skipIf(process.platform !== 'linux')('replaces a lock whose PID now belongs to another user\'s unrelated process', () => {
  const holder = process.ppid
  fs.writeFileSync(lock, String(holder))
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('not yours'), { code: 'EPERM' }) })

  const release = acquireHomeLock(home)
  expect(release).toBeTypeOf('function')
  release?.()
})
