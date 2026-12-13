import type fs from 'node:fs'
import { createAccountLockProbe } from '../../../../apps/desktop/electron/server/server-account-lock-probe.cjs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountInstanceLock } from '../../../../apps/desktop/electron/server/server-account-instance-lock'

// No process, lock file or account touched. Model exclusive ownership independently
// from directory entries: a linked name pins the inode; a replacement does not.
const h = vi.hoisted(() => ({ fs: {}, holder: vi.fn() }))
vi.mock('node:fs', () => ({ default: h.fs }))
vi.mock('../../../../apps/desktop/electron/server/server-account-lock', () => ({
  accountLockHolder: h.holder,
  sameAccountLockInode: (a: Entry, b: Entry) => a.dev === b.dev && a.ino === b.ino,
}))

type Entry = { dev: bigint; ino: bigint; data: string; regular: boolean }
const dir = 'synthetic'
const gate = path.join(dir, 'server-lock.sqlite')
const file = path.join(dir, 'server.lock')
const pid = String(process.pid)
const fail = (code: string) => Object.assign(new Error(code), { code })
const denied = () => Object.assign(fail('ACCOUNT_LOCK_UNVERIFIABLE'), { cause: Object.assign(fail('EPERM'), { syscall: 'kill' }) })

afterEach(() => { vi.restoreAllMocks(); h.holder.mockReset() })

function fixture() {
  let serial = 0n
  const entries = new Map<string, Entry>()
  const descriptors = new Map<number, Entry>()
  const put = (name: string, data = '') => {
    const entry = { dev: 1n, ino: ++serial, data, regular: true }
    entries.set(name, entry)
    return entry
  }
  const stat = (entry: Entry) => ({
    ...entry, isFile: () => entry.regular, nlink: BigInt([...entries.values()].filter(v => v === entry).length),
  })
  const lookup = (name: string) => {
    const value = entries.get(name)
    if (!value) throw fail('ENOENT')
    return value
  }
  const inspect = (name: string, opts?: { throwIfNoEntry?: boolean }) =>
    !entries.has(name) && opts?.throwIfNoEntry === false ? undefined : stat(lookup(name))
  const hooks = { beforeLink: () => {}, beforeRename: () => {}, afterOpen: () => {} }
  Object.assign(h.fs, {
    chmodSync: () => {}, existsSync: (name: string) => entries.has(name),
    statSync: inspect, lstatSync: inspect,
    fstatSync: (fd: number) => stat(descriptors.get(fd)!),
    readdirSync: () => [...entries.keys()].map(name => path.basename(name)),
    openSync(name: string, flags: string) {
      if (flags === 'wx') {
        if (entries.has(name)) throw fail('EEXIST')
        put(name)
      }
      const fd = Number(++serial)
      descriptors.set(fd, lookup(name))
      return fd
    },
    writeFileSync: (fd: number, data: string) => { descriptors.get(fd)!.data = data },
    readFileSync: (fd: number | string) => typeof fd === 'string' ? lookup(fd).data : descriptors.get(fd)!.data,
    closeSync: (fd: number) => descriptors.delete(fd),
    unlinkSync: (name: string) => entries.delete(name),
    rmSync: (name: string) => entries.delete(name),
    linkSync(from: string, to: string) {
      hooks.beforeLink()
      if (entries.has(to)) throw fail('EEXIST')
      entries.set(to, lookup(from))
    },
    renameSync(from: string, to: string) {
      hooks.beforeRename()
      entries.set(to, lookup(from))
      entries.delete(from)
    },
  })
  let exclusive: object | null = null
  class DatabaseSync {
    readonly token = {}
    constructor() { if (!entries.has(gate)) put(gate); hooks.afterOpen() }
    exec(sql: string) {
      expect(sql).toContain('BEGIN EXCLUSIVE')
      if (exclusive) throw Object.assign(new Error('busy'), { errcode: 5 })
      exclusive = this.token
    }
    close() { if (exclusive === this.token) exclusive = null }
  }
  const original = process.getBuiltinModule
  vi.spyOn(process, 'getBuiltinModule').mockImplementation(((name: string) =>
    name === 'node:sqlite' ? { DatabaseSync } : original(name)) as typeof original)
  h.holder.mockImplementation(() => { throw denied() })
  const crash = () => { descriptors.clear(); exclusive = null }
  const witness = () => [...entries.keys()].find(name => name !== file && name !== gate) ?? path.join(dir, 'absent')
  const start = () => {
    const owner = new AccountInstanceLock()
    expect(owner.acquire(dir)).toBe(true)
    expect(lookup(file).data).toBe(pid)
    return owner
  }
  return { entries, put, hooks, crash, witness, start, lookup }
}

it('recovers an interrupted guarded generation despite an uninspectable reused PID, never during ownership', () => {
  const f = fixture()
  f.start()
  const prior = f.lookup(file)
  const probe = createAccountLockProbe({
    fs: h.fs as typeof fs, platform: 'linux',
    kill: () => { throw Object.assign(fail('EPERM'), { syscall: 'kill' }) },
    spawnSync: () => { throw new Error('unexpected process inspection') },
  })
  h.holder.mockImplementation(probe.holder)
  const next = new AccountInstanceLock()
  expect(next.acquire(dir)).toBe(false)
  f.crash()
  expect(next.acquire(dir)).toBe(true)
  expect(f.lookup(file)).not.toBe(prior)
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  next.release()
  expect([...f.entries.keys()]).toEqual([gate])
})

it.each(['missing witness', 'different inode', 'old guard', 'legacy replacement', 'malformed PID', 'alias', 'extra link', 'bad proof', 'old PID'])(
  'keeps an unverified record intact: %s', scenario => {
    const f = fixture()
    f.start()
    f.crash()
    const witness = f.witness()
    if (scenario === 'missing witness') f.entries.delete(witness)
    if (scenario === 'different inode') f.put(witness, pid)
    if (scenario === 'old guard') f.put(gate)
    if (scenario === 'legacy replacement') f.put(file, pid)
    if (scenario === 'malformed PID') f.lookup(file).data = ''
    if (scenario === 'extra link') f.entries.set(path.join(dir, 'other'), f.lookup(file))
    if (scenario === 'bad proof') {
      f.entries.set(witness + '.incomplete', f.lookup(file))
      f.entries.delete(witness)
    }
    if (scenario === 'old PID') f.lookup(file).data = String(process.pid + 1)
    if (scenario === 'alias') f.lookup(file).regular = false
    const record = f.lookup(file)
    expect(() => new AccountInstanceLock().acquire(dir)).toThrow('ACCOUNT_LOCK_UNVERIFIABLE')
    expect(f.lookup(file)).toBe(record)
  },
)

it('does not recover a legacy writer or suppress a lock I/O failure', () => {
  const f = fixture()
  const record = f.put(file, pid)
  h.holder.mockReturnValueOnce(process.pid)
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  expect(() => new AccountInstanceLock().acquire(dir)).toThrow('ACCOUNT_LOCK_UNVERIFIABLE')
  expect(f.lookup(file)).toBe(record)
  h.holder.mockReturnValueOnce(null)
  f.start()
  f.crash()
  h.holder.mockImplementationOnce(() => { throw fail('EACCES') })
  expect(() => new AccountInstanceLock().acquire(dir)).toThrow('EACCES')
  expect(f.lookup(file).data).toBe(pid)
})

it('does not publish a partial generation on interruption or replace a competing legacy publisher', () => {
  const f = fixture()
  f.hooks.beforeLink = () => { throw fail('EIO') }
  expect(() => new AccountInstanceLock().acquire(dir)).toThrow('EIO')
  expect([...f.entries.keys()]).toEqual([gate])
  f.hooks.beforeLink = () => { f.put(file, '313') }
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  expect(f.lookup(file).data).toBe('313')
  expect([...f.entries.keys()]).toEqual([gate, file])
})

it.each(['legacy writer', 'guard', 'witness', 'record'])('preserves a replacement during takeover: %s', scenario => {
  const f = fixture()
  f.start()
  f.crash()
  const witness = f.witness()
  const previous = f.lookup(file)
  let preserved = previous
  f.hooks.beforeRename = () => {
    if (scenario === 'legacy writer') preserved = f.put(file, pid)
    if (scenario === 'guard') f.put(gate)
    if (scenario === 'witness') f.put(witness, pid)
    if (scenario === 'record') f.lookup(file).data = String(process.pid + 1)
  }
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  expect(f.lookup(file)).toBe(preserved)
})

it('never removes replacement files when releasing the old generation', () => {
  const f = fixture()
  const owner = f.start()
  const freshFile = f.put(file, pid)
  const witness = f.witness()
  const freshWitness = f.put(witness, pid)
  owner.release()
  expect(f.lookup(file)).toBe(freshFile)
  expect(f.lookup(witness)).toBe(freshWitness)
})

it('preserves guarded records after inconclusive file or descriptor checks', () => {
  const f = fixture()
  f.start()
  const saved = f.lookup(file)
  f.crash()
  for (const cause of [fail('EACCES'), fail('EIO'), Object.assign(fail('EPERM'), { syscall: 'stat' })]) {
    h.holder.mockImplementationOnce(() => { throw Object.assign(denied(), { cause }) })
    expect(() => new AccountInstanceLock().acquire(dir)).toThrow('ACCOUNT_LOCK_UNVERIFIABLE')
    expect(f.lookup(file)).toBe(saved)
  }
})

it('a replaced guard or an interrupted pending name never certifies a legacy publisher', () => {
  const f = fixture()
  f.hooks.beforeLink = () => { f.put(gate) }
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  expect(f.entries.has(file)).toBe(false)
  f.hooks.beforeLink = () => {}
  f.start()
  f.crash()
  const legacy = f.put(file, pid)
  expect(() => new AccountInstanceLock().acquire(dir)).toThrow('ACCOUNT_LOCK_UNVERIFIABLE')
  expect(f.lookup(file)).toBe(legacy)
})

it('refuses a guard replacement between opening the database and obtaining exclusivity', () => {
  const f = fixture()
  f.put(gate)
  f.hooks.afterOpen = () => { f.put(gate) }
  expect(new AccountInstanceLock().acquire(dir)).toBe(false)
  expect([...f.entries.keys()]).toEqual([gate])
})
