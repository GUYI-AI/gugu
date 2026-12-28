import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

/** The process stops right before its `at`-th change to the disk: that one and everything after it never happens. */
const stop = vi.hoisted(() => ({ at: 0, changes: 0, before: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  const change = (what: string) => {
    if (!stop.at) return
    if (++stop.changes === stop.at) stop.before = what
    if (stop.changes >= stop.at) throw new Error('stopped')
  }
  return { ...fs,
    mkdir: async (...args: Parameters<typeof fs.mkdir>) => { change('mkdir'); return fs.mkdir(...args) },
    rename: async (...args: Parameters<typeof fs.rename>) => { change(`rename to ${basename(String(args[1])).replace(/^[\d-].*(?=\.audit$)/, '')}`); return fs.rename(...args) },
    unlink: async (...args: Parameters<typeof fs.unlink>) => { change('unlink'); return fs.unlink(...args) },
    open: async (...args: Parameters<typeof fs.open>) => {
      const writes = !!(Number(args[1]) & fs.constants.O_WRONLY)
      if (writes) change('create')
      const file = await fs.open(...args)
      if (writes) {
        const write = file.writeFile.bind(file), sync = file.sync.bind(file)
        file.writeFile = async (...data: Parameters<typeof write>) => { change('write'); return write(...data) }
        file.sync = async () => { change('sync'); return sync() }
      }
      return file
    } }
})
const { LocalPasswordVault } = await import('../../../apps/desktop/electron/password-vault/service')
const { seal, unseal } = await import('../../../apps/desktop/electron/password-vault/crypto')
const { hash } = await import('../../../apps/desktop/electron/password-vault/schema')

const owner = randomUUID(), person = {}, roots: string[] = []
afterEach(async () => { stop.at = 0; for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function computer() {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-stopped-')); roots.push(home)
  const root = join(home, 'v1'), key = randomBytes(32)
  /** One run of the App. */
  const run = async <T>(use: (vault: InstanceType<typeof LocalPasswordVault>) => Promise<T>): Promise<T> => {
    const vault = new LocalPasswordVault({ root, accountId: owner, installationBinding: 'here', assertLocalPerson() {}, assertPrivateStorageReady: async () => {},
      acquireFeatureGuard: async () => ({ status: 'ready', signal: new AbortController().signal, assertCurrent() {} }), invalidate: async () => {},
      keys: { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)), unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) } })
    try { return await use(vault) } finally { await vault.dispose().catch(() => undefined) }
  }
  const first = async (at: number) => {
    Object.assign(stop, { at, changes: 0, before: '' })
    await run(vault => vault.list(person)).catch(() => undefined)
    stop.at = 0
    return stop.before
  }
  return { root, vault: join(root, hash(owner)), run, first }
}
/** What installation.json notes once a vault was finished. */
const finished = hash(owner + ':finished')
const login = { origin: 'https://login.example', account: 'someone', password: 'canary' }

describe('a computer whose first vault was interrupted', () => {
  it('sets it up again wherever it stopped, and keeps what is saved then', async () => {
    const stopped: string[] = []
    for (let at = 1; ; at++) {
      const pc = await computer(), before = await pc.first(at)
      if (!before) break
      stopped.push(before)
      const where = `stopped before change ${at} (${before})`
      expect(await pc.run(async vault => { await vault.list(person); await vault.save(person, randomUUID(), login); return (await vault.list(person)).length }), where).toBe(1)
      expect((await pc.run(vault => vault.list(person))).map(item => item.origin), where).toEqual([login.origin])
      expect((JSON.parse(await readFile(join(pc.root, 'installation.json'), 'utf8')) as { owners: string[] }).owners, where).toEqual([hash(owner), finished])
    }
    // Every kind of change was stopped, and each file a first vault writes was stopped just before it was in place.
    expect(new Set(stopped)).toEqual(new Set(['mkdir', 'create', 'write', 'sync', 'unlink', 'rename to installation.json', 'rename to vault.json', 'rename to .audit']))
  })

  it('leaves what was interrupted where it is', async () => {
    const pc = await computer()
    await pc.first(3)
    const [left] = await readdir(pc.root)
    expect(left).toMatch(/^installation\.json\..+\.tmp$/)
    await pc.run(vault => vault.list(person))
    expect(await readdir(pc.root)).toContain(left)
  })
})

describe('a finished vault that lost something is still reported, not set up again', () => {
  const complete = async () => { const pc = await computer(); await pc.run(vault => vault.save(person, randomUUID(), login)); return pc }
  it.each([
    ['its passwords', 'DATA_MISSING', async (pc: Awaited<ReturnType<typeof computer>>) => rm(join(pc.vault, 'vault.json'))],
    ['its passwords, with an unfinished write of them beside it', 'DATA_MISSING', async (pc: Awaited<ReturnType<typeof computer>>) => {
      await writeFile(join(pc.vault, `vault.json.${randomUUID()}.tmp`), await readFile(join(pc.vault, 'vault.json')), { mode: 0o600 }); await rm(join(pc.vault, 'vault.json')) }],
    ['its passwords and its records, whose directory is still there', 'DATA_MISSING', async (pc: Awaited<ReturnType<typeof computer>>) => {
      await rm(join(pc.vault, 'vault.json')); for (const record of await readdir(join(pc.vault, 'audit'))) await rm(join(pc.vault, 'audit', record)) }],
    ['its whole folder', 'DATA_MISSING', async (pc: Awaited<ReturnType<typeof computer>>) => rm(pc.vault, { recursive: true })],
    ['its registration', 'DATA_DAMAGED', async (pc: Awaited<ReturnType<typeof computer>>) => rm(join(pc.root, 'installation.json'))],
  ] as const)('%s', async (_what, code, lose) => {
    const pc = await complete(); await lose(pc)
    const before = await readdir(pc.root, { recursive: true })
    await expect(pc.run(vault => vault.list(person))).rejects.toMatchObject({ code })
    await expect(pc.run(vault => vault.save(person, randomUUID(), login))).rejects.toMatchObject({ code })
    expect(await readdir(pc.root, { recursive: true })).toEqual(before)
  })
  // Whatever became of its name, a file of ours is not set up over: it may be the passwords.
  it.each(['installation.json.tmp', `installation.json.${randomUUID()}`, 'installation (1).json', 'vault.json.bak', '.vault.json.icloud', '._vault.json'])('nor beside a copy of its files (%s)', async name => {
    const first = await computer(), later = await complete()
    await mkdir(first.root, { mode: 0o700 }); await writeFile(join(first.root, name), 'x', { mode: 0o600 })
    await expect(first.run(vault => vault.list(person))).rejects.toMatchObject({ code: 'DATA_DAMAGED' })
    await rm(join(later.vault, 'audit'), { recursive: true }); await rename(join(later.vault, 'vault.json'), join(later.vault, name))
    await expect(later.run(vault => vault.save(person, randomUUID(), login))).rejects.toMatchObject({ code: 'DATA_MISSING' })
    expect(await readdir(later.vault)).toEqual([name])
  })
})

describe('passwords that are gone', () => {
  const list = (pc: Awaited<ReturnType<typeof computer>>) => pc.run(async vault => (await vault.list(person)).map(item => item.origin))
  const add = (pc: Awaited<ReturnType<typeof computer>>, name: string) => pc.run(vault => vault.save(person, randomUUID(), { ...login, origin: `https://${name}.example` }))
  const empty = (pc: Awaited<ReturnType<typeof computer>>) => pc.run(vault => vault.startEmpty(person))
  const registration = async (pc: Awaited<ReturnType<typeof computer>>) => JSON.parse(await readFile(join(pc.root, 'installation.json'), 'utf8')) as { owners: string[] }
  /** As every Gugu before `finished` was noted leaves it. */
  const older = async (pc: Awaited<ReturnType<typeof computer>>) => writeFile(join(pc.root, 'installation.json'), JSON.stringify({ ...await registration(pc), owners: [hash(owner)] }), { mode: 0o600 })
  it('are told from a first use for a vault of an older Gugu too, once it was opened', async () => {
    const pc = await computer(); await add(pc, 'old'); await older(pc)
    expect(await list(pc)).toEqual(['https://old.example'])
    await rm(pc.vault, { recursive: true })
    await expect(list(pc)).rejects.toMatchObject({ code: 'DATA_MISSING' })
  })
  it('are read all the same when that cannot be noted', async () => {
    const pc = await computer(); await add(pc, 'old'); await older(pc)
    Object.assign(stop, { at: 1, changes: 0 })
    expect(await list(pc)).toEqual(['https://old.example'])
    stop.at = 0
    expect((await registration(pc)).owners).toEqual([hash(owner)])
    await list(pc)
    expect((await registration(pc)).owners).toEqual([hash(owner), finished])
  })
  describe.each<string>(['vault.json', 'folder'])('(%s)', what => {
    const lose = (pc: Awaited<ReturnType<typeof computer>>) => rm(what === 'folder' ? pc.vault : join(pc.vault, what), { recursive: true })
    it('are gone on without when the person says so, and come back when their folder does', async () => {
      const pc = await computer(), copy = `${pc.root}-copy`; await add(pc, 'old'); await cp(pc.root, copy, { recursive: true }); await lose(pc)
      const left = await readdir(pc.root, { recursive: true })
      await empty(pc)
      expect(await list(pc)).toEqual([])
      expect(await readdir(pc.root, { recursive: true })).toEqual(expect.arrayContaining(left))
      await add(pc, 'new'); await empty(pc)
      expect(await list(pc)).toEqual(['https://new.example'])
      await rm(pc.root, { recursive: true }); await rename(copy, pc.root)
      expect(await list(pc)).toEqual(['https://old.example'])
    })
    it('are gone on without in an App that had them open, and is locked again', async () => {
      const pc = await computer(); await add(pc, 'old')
      await pc.run(async vault => {
        await vault.list(person); await vault.lock(); await (what === 'folder' ? rm(pc.root, { recursive: true }) : lose(pc))
        for (let i = 0; i < 2; i++) await expect(vault.list(person)).rejects.toMatchObject({ code: 'DATA_MISSING' })
        await vault.startEmpty(person); expect(await vault.list(person)).toEqual([])
        await vault.save(person, randomUUID(), login)
      })
      expect(await list(pc)).toEqual([login.origin])
    })
    it('are still reported when it stopped while starting empty', async () => {
      for (let at = 1; ; at++) {
        const pc = await computer(); await add(pc, 'old'); await lose(pc)
        Object.assign(stop, { at, changes: 0, before: '' }); await empty(pc).catch(() => undefined); stop.at = 0
        if (!stop.before) break
        const where = `stopped before change ${at} (${stop.before})`
        const made = (await readdir(pc.vault).catch((): string[] => [])).includes('vault.json')
        expect(await list(pc).catch((error: { code: string }) => error.code), where).toEqual(made ? [] : 'DATA_MISSING')
        await empty(pc); expect(await list(pc), where).toEqual([])
      }
    })
  })
})

describe('files in the vault\'s folders that are not ours', () => {
  const put = (directory: string, name: string) => writeFile(join(directory, name), 'x', { mode: 0o644 })
  const works = async (pc: Awaited<ReturnType<typeof computer>>, saved: number) => {
    expect(await pc.run(vault => vault.list(person))).toHaveLength(saved)
    await pc.run(vault => vault.save(person, randomUUID(), login))
    expect(await pc.run(vault => vault.list(person))).toHaveLength(saved + 1)
  }
  describe.each(['.DS_Store', 'Thumbs.db', 'desktop.ini', '._audit', 'notes.txt'])('%s', name => {
    it('does not keep the first vault from being set up', async () => {
      const pc = await computer()
      await mkdir(pc.root, { mode: 0o700 }); await put(pc.root, name)
      await works(pc, 0)
    })
    it('is no vault in a folder where the setup stopped', async () => {
      let pc = await computer()
      for (let at = 1; await pc.first(at) !== 'rename to vault.json'; at++) pc = await computer()
      await put(pc.vault, name)
      await works(pc, 0)
    })
    it('beside saved passwords and their records changes nothing, and stays', async () => {
      const pc = await computer(), folders = [pc.root, pc.vault, join(pc.vault, 'audit')]
      await works(pc, 0)
      for (const folder of folders) await put(folder, name)
      await works(pc, 1)
      for (const folder of folders) expect(await readdir(folder)).toContain(name)
    })
  })
  it('records of another vault, copied in with its files, stay and keep nothing from being saved', async () => {
    const pc = await computer(), other = await computer(), audit = join(pc.vault, 'audit')
    await works(pc, 0); await works(other, 0)
    const [theirs] = await readdir(join(other.vault, 'audit')), old = theirs!.replace(/^\d{13}/, '1500000000000')
    await cp(join(other.vault, 'audit'), audit, { recursive: true }); await cp(join(audit, theirs!), join(audit, old))
    await works(pc, 1)
    expect(await readdir(audit)).toEqual(expect.arrayContaining([theirs, old]))
  })
})
