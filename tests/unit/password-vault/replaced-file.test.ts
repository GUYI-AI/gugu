import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Invalidation } from '../../../apps/desktop/electron/password-vault/contracts'
import type { SyncChange } from '../../../apps/desktop/electron/password-vault/management'

/** Runs once, when the vault has begun to write a file of that kind: its new content is beside it, not yet in place. */
const writing = vi.hoisted(() => ({ kind: '', then: async () => {} }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    const file = await fs.open(...args)
    if (writing.kind && Number(args[1]) & fs.constants.O_WRONLY && String(args[0]).includes(writing.kind)) { writing.kind = ''; await writing.then() }
    return file
  } }
})
const { seal, unseal } = await import('../../../apps/desktop/electron/password-vault/crypto')
const { hash } = await import('../../../apps/desktop/electron/password-vault/schema')
const { LocalPasswordVault } = await import('../../../apps/desktop/electron/password-vault/service')
type LocalPasswordVault = InstanceType<typeof LocalPasswordVault>

const owner = randomUUID(), person = {}, roots: string[] = [], vaults: LocalPasswordVault[] = []
afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.dispose().catch(() => undefined)
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const login = (name: string) => ({ origin: `https://${name}.example`, account: name, password: `canary-${name}` })
const value = (name: string) => ({ ...login(name), name: '', accountSecret: false, fields: [], grants: [], sites: [] })

/** A computer with two saved passwords and a copy of its files beside them. */
async function computer() {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-replaced-')); roots.push(base)
  const root = join(base, 'v1'), key = randomBytes(32), published: SyncChange[] = [], ended: Invalidation[] = []
  const start = () => {
    const vault = new LocalPasswordVault({ root, accountId: owner, installationBinding: 'here', assertLocalPerson() {}, assertOwnedLocalAgent() {}, assertPrivateStorageReady: async () => {},
      acquireFeatureGuard: async () => ({ status: 'ready', signal: new AbortController().signal, assertCurrent() {} }), invalidate: async event => { ended.push(event) },
      sync: { publish: async change => { published.push(change) }, opened: async () => {}, wrote: async () => {} },
      keys: { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)), unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) } })
    vaults.push(vault)
    return vault
  }
  const folder = join(root, hash(owner)), file = join(folder, 'vault.json'), copy = join(base, 'copy')
  const first = start()
  await first.save(person, randomUUID(), login('one')); await first.save(person, randomUUID(), login('two')); await first.dispose()
  await cp(root, copy, { recursive: true })
  const kept = await readFile(file)
  return { root, folder, file, start, published, ended, copy, unchanged: async () => expect((await readFile(file)).equals(kept)).toBe(true),
    /** Everything of this kind goes away, and later comes back as it was. */
    away: (what: 'folder' | 'root') => rm(what === 'root' ? root : folder, { recursive: true }),
    back: async (what: 'folder' | 'root') => { const to = what === 'root' ? root : folder; await rm(to, { recursive: true, force: true }); await cp(what === 'root' ? copy : join(copy, hash(owner)), to, { recursive: true }) } }
}
const names = async (vault: LocalPasswordVault) => (await vault.list(person)).map(item => item.origin.slice('https://'.length, -'.example'.length)).sort()
/** Every way a change of the person, an Agent, a connector or the sync reaches vault.json. */
const writes: [string, (vault: LocalPasswordVault) => Promise<unknown>][] = [
  ['a new password', async vault => vault.save(person, randomUUID(), login('new'))],
  ['an edited one', async vault => vault.save(person, randomUUID(), login('edited'), (await vault.list(person))[0]!.reference)],
  ['a deletion', async vault => vault.delete(person, randomUUID(), (await vault.list(person))[0]!.reference)],
  ['who may use one', async vault => vault.setGrants(person, (await vault.list(person))[0]!.reference, [{ subject: `agent:${randomUUID()}`, level: 'read' }])],
  ['what the sync pulled', async vault => vault.syncApply(person, [{ id: randomUUID(), value: value('pulled') }])],
]

describe('a vault whose file was replaced by another vault\'s while it was open', () => {
  describe.each(['folder', 'root'] as const)('its %s went away and came back', what => {
    it.each(writes)('%s is refused, changes nothing, and the next use shows what is there', async (_name, write) => {
      const pc = await computer()
      await pc.away(what)
      const vault = pc.start()
      expect(await names(vault)).toEqual([])
      await vault.save(person, randomUUID(), login('meanwhile'))
      await pc.back(what)
      const records = await readdir(join(pc.folder, 'audit')); pc.published.length = pc.ended.length = 0
      await expect(write(vault)).rejects.toMatchObject({ code: 'REPLACED' })
      await pc.unchanged()
      expect(await readdir(join(pc.folder, 'audit'))).toEqual(records)
      expect(await readdir(pc.folder)).toEqual(['audit', 'vault.json'])
      // Nothing of it went to the cloud, and what waited on the old vault ended.
      expect(pc.published).toEqual([])
      expect(pc.ended.map(event => event.reason)).toEqual(expect.arrayContaining(['replaced']))
      expect(await names(vault)).toEqual(['one', 'two'])
      // Trying again saves it there, and every value is still there to be read.
      await vault.save(person, randomUUID(), login('again'))
      for (const item of await vault.list(person)) expect((await vault.reveal(person, item.reference)).password).toBe(`canary-${item.account}`)
      await vault.dispose()
      expect(await names(pc.start())).toEqual(['again', 'one', 'two'])
    })
  })

  it('leaves no record of its own among the other one\'s: when a value is shown, when the records are cleared, when the App ends', async () => {
    const pc = await computer()
    await pc.away('folder')
    for (const end of [async (vault: LocalPasswordVault) => vault.reveal(person, (await vault.list(person))[0]!.reference), (vault: LocalPasswordVault) => vault.clearAudit(person)]) {
      const vault = pc.start()
      await vault.save(person, randomUUID(), login('meanwhile'))
      await pc.back('folder')
      const records = await readdir(join(pc.folder, 'audit'))
      await expect(end(vault)).rejects.toMatchObject({ code: 'REPLACED' })
      expect(await readdir(join(pc.folder, 'audit'))).toEqual(records)
      await vault.dispose(); await pc.away('folder')
    }
    const vault = pc.start()
    expect(await names(vault)).toEqual([])
    await pc.back('folder')
    const records = await readdir(join(pc.folder, 'audit'))
    // Ends without a failure: a sign-out must not keep the old vault open.
    await vault.dispose()
    expect(await readdir(join(pc.folder, 'audit'))).toEqual(records)
    await pc.unchanged()
    const next = pc.start()
    for (const item of await next.list(person)) await next.reveal(person, item.reference)
  })

  describe('comes back while a write is under way', () => {
    // Over what is there, as a copy of a backup or a sync folder does.
    const during = (pc: Awaited<ReturnType<typeof computer>>, kind: string) => Object.assign(writing, { kind, then: () => cp(join(pc.copy, hash(owner)), pc.folder, { recursive: true }) })
    it('of the empty one itself', async () => {
      const pc = await computer(), vault = pc.start()
      await pc.away('folder'); during(pc, 'vault.json.')
      await expect(vault.list(person)).rejects.toMatchObject({ code: 'REPLACED' })
      await pc.unchanged()
      expect(await names(vault)).toEqual(['one', 'two'])
    })
    it('of the registration of a first setup', async () => {
      const pc = await computer(), vault = pc.start(), registration = await readFile(join(pc.root, 'installation.json'))
      await pc.away('root'); Object.assign(writing, { kind: 'installation.json.', then: () => cp(pc.copy, pc.root, { recursive: true }) })
      await expect(vault.list(person)).rejects.toMatchObject({ code: 'REPLACED' })
      expect((await readFile(join(pc.root, 'installation.json'))).equals(registration)).toBe(true)
      await pc.unchanged()
      expect(await names(vault)).toEqual(['one', 'two'])
    })
    it('of a new password', async () => {
      const pc = await computer(), vault = pc.start()
      await pc.away('folder'); await vault.list(person); during(pc, 'vault.json.')
      await expect(vault.save(person, randomUUID(), login('new'))).rejects.toMatchObject({ code: 'REPLACED' })
      await pc.unchanged()
      expect(await names(vault)).toEqual(['one', 'two'])
    })
    it('of a record', async () => {
      const pc = await computer(), vault = pc.start()
      await pc.away('folder'); await vault.save(person, randomUUID(), login('meanwhile'))
      const own = await readdir(join(pc.folder, 'audit')), theirs = await readdir(join(pc.copy, hash(owner), 'audit')), [item] = await vault.list(person)
      during(pc, '.audit.')
      await expect(vault.reveal(person, item!.reference)).rejects.toMatchObject({ code: 'REPLACED' })
      expect((await readdir(join(pc.folder, 'audit'))).sort()).toEqual([...own, ...theirs].sort())
      await pc.unchanged()
    })
  })

  it('a file that cannot be read is not written over', async () => {
    const pc = await computer(), vault = pc.start()
    expect(await names(vault)).toEqual(['one', 'two'])
    await writeFile(pc.file, '{"schema":1,', { mode: 0o600 })
    await expect(vault.save(person, randomUUID(), login('new'))).rejects.toMatchObject({ code: 'DATA_DAMAGED' })
    expect(await readFile(pc.file, 'utf8')).toBe('{"schema":1,')
  })
})

describe('the same vault is written as before', () => {
  it('one change after another, and what another computer changed in between', async () => {
    const pc = await computer(), vault = pc.start()
    for (const name of ['three', 'four']) await vault.save(person, randomUUID(), login(name))
    const [one] = await vault.list(person)
    await vault.syncApply(person, [{ id: randomUUID(), value: value('pulled') }, { id: one!.reference.id, value: value('one') }])
    await vault.save(person, randomUUID(), login('five'))
    expect(await names(vault)).toEqual(['five', 'four', 'one', 'pulled', 'three', 'two'])
  })
  it('over an older copy of itself, by its id and not by its age', async () => {
    const pc = await computer(), vault = pc.start()
    await vault.save(person, randomUUID(), login('three'))
    await pc.back('folder')
    await vault.save(person, randomUUID(), login('four'))
    expect(await names(vault)).toEqual(['four', 'one', 'three', 'two'])
  })
  it.each(['folder', 'root'] as const)('where its files went away and nothing took their place: what was open is kept (%s)', async what => {
    const pc = await computer(), vault = pc.start()
    await vault.list(person)
    await pc.away(what)
    await vault.save(person, randomUUID(), login('three'))
    await vault.dispose()
    expect(await names(pc.start())).toEqual(['one', 'three', 'two'])
  })
})
