import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { VaultError } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { KeyTries } from '../../../apps/desktop/electron/password-vault/key-tries'
import { LocalPasswordVault } from '../../../apps/desktop/electron/password-vault/service'
import { VaultSync, syncDirectory } from '../../../apps/desktop/electron/password-vault/sync'
import { passwordCloudMany } from './passwordCloudMany'

// A computer whose key of the passwords does not open any more: what it is offered, and what becomes of its files and of the cloud.
const owner = randomUUID(), person = {}, roots: string[] = [], running: { stop(): Promise<void> }[] = []
afterEach(async () => { for (const app of running.splice(0)) await app.stop().catch(() => undefined); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function world() {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-way-out-')); roots.push(base)
  const cloud = passwordCloudMany()
  const computer = (id: string) => {
    const folder = join(base, id), root = syncDirectory(folder, owner), store = { key: randomBytes(32), vault: true, device: true, there: true }
    const keys = { verifyPerson: async () => {},
      wrap: async (bytes: Buffer, binding: string) => { if (!store.there) throw new VaultError('SYSTEM_STORAGE_UNAVAILABLE'); return JSON.stringify(seal(store.key, bytes, binding)) },
      unwrap: async (wrapped: string, binding: string) => {
        if (!store.there) throw new VaultError('SYSTEM_STORAGE_UNAVAILABLE')
        if (!(binding.includes('sync-device') ? store.device : store.vault)) throw new VaultError('CANNOT_UNLOCK')
        try { return unseal(store.key, JSON.parse(wrapped), binding) } catch { throw new VaultError('CANNOT_UNLOCK') }
      } }
    const start = () => {
      const port: { sync?: VaultSync } = {}, tries = new KeyTries(join(root, 'vault-key-tries.json'))
      const vault = new LocalPasswordVault({ root: join(folder, owner), accountId: owner, installationBinding: 'here', assertLocalPerson() {}, assertOwnedLocalAgent() {}, assertPrivateStorageReady: async () => {},
        acquireFeatureGuard: async () => ({ status: 'ready', signal: new AbortController().signal, assertCurrent() {} }), invalidate: async () => {}, keys: tries.watch(keys),
        sync: { publish: change => port.sync!.publish(change), opened: value => port.sync!.opened(value), wrote: value => port.sync!.wrote(value) } })
      const sync = port.sync = new VaultSync({ root, ownerId: owner, deviceId: id, keys, changed() {}, rpc: cloud.rpc, vaultKeyLost: () => tries.lost(),
        vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes), startEmpty: () => vault.startEmpty(person), setAside: to => vault.setAside(person, to) } })
      const app = { id, sync, vault, stop: async () => { await vault.dispose(); await sync.close() },
        pull: () => sync.refresh().catch(() => undefined).then(() => sync.view()),
        save: (name: string) => vault.save(person, randomUUID(), { origin: `https://${name}.example`, account: name, password: `${name}-password` }),
        has: () => vault.syncExport(person).then(items => items.map(item => item.password.replace('-password', '')).sort(), (error: { code: string }) => error.code) }
      running.push(app); return app
    }
    /** The keys failed before, long ago and before this start: the next failure is the one that counts. */
    const long = async (which = 'key-tries') => {
      for (const name of (await readdir(root)).filter(entry => entry.includes(which)))
        await writeFile(join(root, name), JSON.stringify({ since: Date.now() - 11 * 60_000, last: Date.now() - 60_000, run: 'before', restarted: false, tries: 2 }))
    }
    /** The system's key store begins anew, as after a reset of the login keychain. */
    const loseKeys = () => { store.key = randomBytes(32) }
    /** Every file there is, by its path, but for the counters. */
    const files = async (from = folder) => Object.fromEntries(await Promise.all((await readdir(from, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.name.includes('key-tries'))
      .map(async entry => { const path = join(entry.parentPath, entry.name); return [path.slice(from.length + 1), await readFile(path, 'base64')] as const })))
    /** The same by what they say: the record of the sync is written anew by any pull. */
    const holds = async () => { const all = await files(), record = join('sync', owner, 'sync-device.json'), text = all[record]; return { ...all, ...(text ? { [record]: JSON.parse(Buffer.from(text, 'base64').toString()) } : {}) } }
    /** Starts until the way out is said. */
    const lost = async () => { let app = start(); await app.pull(); await app.has(); await app.stop(); await long(); app = start(); await app.has(); await app.pull(); return app }
    return { id, folder, root, store, start, long, loseKeys, files, holds, lost, aside: async () => (await readdir(root)).filter(name => name.startsWith('set-aside-')).map(name => join(root, name)) }
  }
  const admit = async (from: ReturnType<ReturnType<typeof computer>['start']>, to: ReturnType<ReturnType<typeof computer>['start']>) => {
    await to.pull(); await from.pull(); await from.sync.challenge(to.id); await to.pull(); await from.pull(); await from.sync.approve(to.id); await to.pull(); return to.pull()
  }
  /** `here` with two passwords in the cloud, stopped. */
  const synced = async () => { const here = computer('here'), app = here.start(); await app.save('a'); await app.save('b'); await app.pull(); expect(await app.pull()).toMatchObject({ state: 'ready' }); expect(cloud.live()).toBe(2); await app.stop(); return here }
  return { base, cloud, computer, admit, synced }
}

describe('what is offered', () => {
  it('nothing at first; only once the key failed for long enough', async () => {
    const w = await world(), here = await w.synced(); here.loseKeys()
    const app = here.start(); expect(await app.has()).toBe('CANNOT_UNLOCK')
    for (let i = 0; i < 5; i++) expect(await app.pull()).toEqual({ state: 'off' })
    await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'CANNOT_UNLOCK' }); await app.stop()
    expect(w.cloud.live()).toBe(2); expect(await here.aside()).toEqual([])
    expect((await here.lost()).sync.view()).toEqual({ state: 'lost', way: 'reset', kept: false })
  })
  it.each(['reset', 'restore'])('stays said while the cloud is asked again (%s)', async way => {
    const w = await world(), here = await w.synced(); if (way === 'reset') here.loseKeys(); else here.store.vault = false
    const app = await here.lost(), said = app.sync.view(); expect(said).toMatchObject({ state: 'lost', way })
    const seen: unknown[] = []; w.cloud.net.before = async () => { await app.has(); seen.push(app.sync.view()) }
    expect(await app.pull()).toEqual(said); expect(seen.length).toBeGreaterThan(0); for (const view of seen) expect(view).toEqual(said)
  })
  it('nothing while the cloud cannot be asked, and none that it said before', async () => {
    const w = await world(), here = await w.synced(); here.loseKeys()
    const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'reset' })
    w.cloud.net.offline = true; expect(await app.pull()).toEqual({ state: 'off' })
    w.cloud.net.offline = false; expect(await app.pull()).toMatchObject({ way: 'reset' })
  })
  it('for one that waits: the code or starting over only where no computer is left to let it in', async () => {
    const w = await world(), here = await w.synced(), other = w.computer('other').start(), first = here.start()
    expect(await other.pull()).toEqual({ state: 'joining', recovery: false }); await w.admit(first, other); await first.stop()
    const third = w.computer('third').start(); expect(await third.pull()).toEqual({ state: 'joining', recovery: false })
    w.cloud.remove('here'); expect(await third.pull()).toEqual({ state: 'joining', recovery: false })
    w.cloud.remove('other'); expect(await third.pull()).toEqual({ state: 'joining', recovery: false, way: 'reset', kept: false })
    w.cloud.code(); expect(await third.pull()).toEqual({ state: 'joining', recovery: true, way: 'recover', kept: false })
    w.cloud.net.offline = true; expect(await third.pull()).toMatchObject({ state: 'joining', way: undefined })
  })
})

describe('a key that may open yet is not given up', () => {
  it('the key store opens it again after the page said to start over: nothing is touched, and the files need no new key', async () => {
    const w = await world(), here = await w.synced(), key = here.store.key; here.loseKeys()
    const app = await here.lost(), before = await here.holds(); expect(app.sync.view()).toMatchObject({ way: 'reset' })
    here.store.key = key
    await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'STATE' })
    expect(await here.holds()).toEqual(before); expect(w.cloud.live()).toBe(2); expect(app.sync.view()).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b'])
  })
  it('the same where only this device\'s key opens again: the cloud still gives them to it', async () => {
    const w = await world(), here = await w.synced(); here.store.vault = here.store.device = false
    const app = await here.lost(), before = await here.holds(); expect(app.sync.view()).toMatchObject({ way: 'reset' })
    here.store.device = true
    await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'STATE' })
    expect(await here.holds()).toEqual(before); expect(w.cloud.live()).toBe(2); expect(app.sync.view()).toEqual({ state: 'lost', way: 'restore', kept: false })
  })
  it.each([['this device\'s', 'device', 'vault-key-tries', 'vault'], ['the passwords\'', 'vault', 'device-key-tries', 'device']] as const)('%s key failed only now, the other one for long: only trying again', async (_which, recent, long, other) => {
    const w = await world(), here = await w.synced(); here.store[other] = false
    let app = here.start(); await app.pull(); await app.has(); await app.stop(); await here.long(long)
    here.store[recent] = false; const before = await here.holds()
    app = here.start(); await app.has(); expect(await app.pull()).toEqual({ state: 'off' })
    for (const way of ['reset', 'restore', 'join'] as const) await expect(app.sync.takeWayOut(way)).rejects.toBeTruthy()
    expect(await here.holds()).toEqual(before); expect(w.cloud.live()).toBe(2); expect(w.cloud.members()).toEqual(['here:approved'])
    // That one opens again: now it is said for the other one alone.
    here.store[recent] = true; expect(await app.pull()).toMatchObject({ state: 'lost', way: other === 'vault' ? 'restore' : 'reset', kept: other !== 'vault' })
  })
  it('one that waits, and its passwords failed only now: nobody can let it in, and still nothing is given up', async () => {
    const w = await world(), here = await w.synced(); await rm(join(here.root, 'sync-device.json')); here.store.vault = false
    const app = here.start(); expect(await app.pull()).toEqual({ state: 'joining', recovery: false, way: 'retry', kept: false })
    const before = await here.holds(); await expect(app.sync.takeWayOut('reset')).rejects.toBeTruthy(); expect(await here.holds()).toEqual(before); expect(w.cloud.live()).toBe(2)
    here.store.vault = true; expect(await app.pull()).toMatchObject({ way: 'reset', kept: true })
  })
  it('a file that cannot be read is no matter of keys: said as it is, and nothing is touched', async () => {
    const w = await world(), here = await w.synced(); here.loseKeys(); const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'reset' })
    const record = join(here.root, 'sync-device.json'), text = await readFile(record, 'utf8'); await rm(record); await mkdir(record)
    await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    expect(app.sync.view()).toEqual({ state: 'off' }); expect(await here.aside()).toEqual([]); expect(w.cloud.live()).toBe(2)
    await rm(record, { recursive: true }); await writeFile(record, text); expect(await app.pull()).toMatchObject({ way: 'reset' })
  })
  it('a computer let in whose first pull was cut off tries again by itself', async () => {
    const w = await world(), here = await w.synced(), first = here.start(), other = w.computer('other').start()
    await other.pull(); await first.pull(); await first.sync.challenge('other'); await other.pull(); await first.pull(); await first.sync.approve('other')
    // Let in, but its share is not there yet: it shows as waiting still.
    const share = w.cloud.withhold('other'); expect(await other.pull()).toEqual({ state: 'joining' })
    // What its first opening of the passwords asked for is over.
    await new Promise(resolve => setTimeout(resolve, 50)); expect(await other.pull()).toEqual({ state: 'joining' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      w.cloud.net.offline = true; await other.pull(); w.cloud.net.offline = false; share(); w.cloud.calls.length = 0
      await vi.advanceTimersByTimeAsync(14_000); expect(w.cloud.calls).toEqual([])
      await vi.advanceTimersByTimeAsync(1_001)
    } finally { vi.useRealTimers() }
    await vi.waitFor(() => expect(other.sync.view()).toMatchObject({ state: 'ready' })); expect(await other.has()).toEqual(['a', 'b'])
  })
})

describe('taking it', () => {
  it('join: a new key asks, another computer allows it, and everything comes back; the old files are kept as they were', async () => {
    const w = await world(), here = await w.synced(), first = here.start(), other = w.computer('other').start(); await w.admit(first, other); await first.stop()
    const before = await here.files(); here.loseKeys()
    const app = await here.lost(); expect(app.sync.view()).toEqual({ state: 'lost', way: 'join', kept: false })
    expect(await app.sync.takeWayOut('join')).toMatchObject({ state: 'joining' })
    const [aside] = await here.aside(), kept = await here.files(aside)
    expect(kept['sync-device.json']).toBe(before[join('sync', owner, 'sync-device.json')])
    const passwords = Object.entries(before).filter(([path]) => path.startsWith(owner)); expect(passwords.length).toBeGreaterThan(2)
    for (const [path, bytes] of passwords) expect(kept[join('passwords', path.slice(owner.length + 1))]).toBe(bytes)
    expect(await w.admit(other, app)).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b'])
  })
  it('reset: deletes them in the cloud, begins empty, and the next password goes there again', async () => {
    const w = await world(), here = await w.synced(); here.loseKeys()
    const app = await here.lost(); expect(await app.sync.takeWayOut('reset')).toEqual({ state: 'off' })
    expect(w.cloud.made).toBe(false); expect(await app.has()).toEqual([]); expect(await here.aside()).toHaveLength(1)
    await app.save('c'); await app.pull(); expect(await app.pull()).toMatchObject({ state: 'ready' }); expect(w.cloud.live()).toBe(1)
    await app.stop(); const again = here.start(); expect(await again.pull()).toMatchObject({ state: 'ready' }); expect(await again.has()).toEqual(['c'])
  })
  it.each(['device', 'vault'] as const)('the new keys begin with no failures of their own: one is not enough to give it up (%s)', async which => {
    const w = await world(), here = await w.synced(); here.loseKeys(); let app = await here.lost(); await app.sync.takeWayOut('reset')
    await app.save('c'); await app.stop(); here.store[which] = false
    app = here.start(); await app.has(); expect(await app.pull()).toEqual({ state: 'off' })
  })
  it('reset ❌ empties passwords here that open: they stay, and go to the cloud again', async () => {
    // Only the record of the sync is gone, as after it was removed: it asked again, which nobody can allow.
    const w = await world(), here = await w.synced(); await rm(join(here.root, 'sync-device.json'))
    const app = here.start(); expect(await app.pull()).toEqual({ state: 'joining', recovery: false, way: 'reset', kept: true })
    const passwords = async () => Object.entries(await here.files()).filter(([path]) => path === join(owner, 'installation.json') || path.endsWith('vault.json'))
    const before = await passwords(); expect(before).toHaveLength(2)
    expect(await app.sync.takeWayOut('reset')).toMatchObject({ state: 'ready' })
    expect(await app.has()).toEqual(['a', 'b']); expect(w.cloud.live()).toBe(2); expect(await here.aside()).toEqual([]); expect(await passwords()).toEqual(before)
  })
  it('a record that cannot be read: no new key for it by itself, then the same way out with the passwords kept', async () => {
    const w = await world(), here = await w.synced(), record = join(here.root, 'sync-device.json'), text = await readFile(record, 'utf8')
    for (const broken of [text.slice(0, 40), '', JSON.stringify({ ...JSON.parse(text), later: true })]) {
      await writeFile(record, broken); const app = here.start(); w.cloud.calls.length = 0
      expect(await app.pull()).toEqual({ state: 'off' }); expect(w.cloud.calls).toEqual([]); expect(await readFile(record, 'utf8')).toBe(broken); await app.stop()
    }
    const app = await here.lost(); expect(app.sync.view()).toEqual({ state: 'lost', way: 'reset', kept: true })
    expect(await app.sync.takeWayOut('reset')).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b']); expect(w.cloud.live()).toBe(2)
  })
  it('restore: files brought from another computer, which only that one opens, make room for the cloud\'s', async () => {
    const w = await world(), here = await w.synced(), moved = w.computer('moved')
    await cp(here.folder, moved.folder, { recursive: true }); const first = here.start(); let app = moved.start()
    // Another computer's record of the sync is not this one's: it asks like any new one.
    expect(await app.pull()).toMatchObject({ state: 'joining' }); await w.admit(first, app); await app.stop()
    app = await moved.lost(); expect(app.sync.view()).toEqual({ state: 'lost', way: 'restore', kept: false })
    expect(await app.sync.takeWayOut('restore')).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b'])
    expect(w.cloud.members()).toEqual(['here:approved', 'moved:approved']); expect(await moved.aside()).toHaveLength(1)
  })
  it('restore ❌ where one in the cloud does not open: nothing is moved for what would not come', async () => {
    const w = await world(), here = await w.synced(); here.store.vault = false; const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'restore' })
    const before = await here.files(); w.cloud.spoil()
    await expect(app.sync.takeWayOut('restore')).rejects.toBeTruthy(); expect(await here.files()).toEqual(before); expect(w.cloud.live()).toBe(2)
  })
  it('empty: a key that opens is kept with its membership, for the cloud can be wrong and have them again', async () => {
    const w = await world(), here = await w.synced(), record = join(here.root, 'sync-device.json'), before = JSON.parse(await readFile(record, 'utf8'))
    here.store.vault = false; w.cloud.net.empty = true
    const app = await here.lost(); expect(app.sync.view()).toEqual({ state: 'lost', way: 'empty', kept: false })
    await app.sync.takeWayOut('empty'); here.store.vault = true
    expect(JSON.parse(await readFile(record, 'utf8'))).toMatchObject({ publicKey: before.publicKey, trusted: before.trusted })
    expect(await here.aside()).toHaveLength(1); expect(await app.has()).toEqual([])
    w.cloud.net.empty = false; await app.pull(); expect(await app.pull()).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b'])
  })
  it('empty with a key that does not open: the files are moved, none is deleted', async () => {
    const w = await world(), here = await w.synced(), before = Object.values(await here.files()).sort(); here.loseKeys()
    await w.cloud.rpc('password_vault_request', { p_device_id: 'here', p_public_key: 'x', p_commitment: 'y' }); await w.cloud.rpc('password_vault_reset', { p_device_id: 'here' })
    const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'empty' }); await app.sync.takeWayOut('empty')
    const kept = Object.values(await here.files((await here.aside())[0])); expect(await app.has()).toEqual([])
    for (const bytes of before) expect(kept).toContain(bytes)
  })
  it('is asked once more: another computer let in meanwhile, or no answer, and nothing is touched', async () => {
    const w = await world(), here = await w.synced(), first = here.start(), other = w.computer('other').start(); await w.admit(first, other); await first.stop(); here.loseKeys()
    const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'join' }); const before = await here.files()
    w.cloud.net.offline = true; await expect(app.sync.takeWayOut('join')).rejects.toMatchObject({ code: 'STATE' }); w.cloud.net.offline = false
    await app.pull(); await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'STATE' })
    w.cloud.remove('other'); await expect(app.sync.takeWayOut('join')).rejects.toMatchObject({ code: 'STATE' })
    expect(app.sync.view()).toMatchObject({ way: 'reset' })
    expect(await here.files()).toEqual(before); expect(w.cloud.members()).toEqual(['here:approved']); expect(w.cloud.live()).toBe(2)
  })
  it.each(['vault.json', 'everything'])('goes on where the files were removed after the page said it: %s', async gone => {
    const w = await world(), here = await w.synced(); here.loseKeys(); const app = await here.lost(); expect(app.sync.view()).toMatchObject({ way: 'reset' })
    const folder = join(here.folder, owner)
    if (gone === 'everything') await rm(folder, { recursive: true })
    else for (const name of await readdir(folder, { recursive: true })) if (name.endsWith('vault.json')) await rm(join(folder, name))
    expect(await app.has()).toBe('DATA_MISSING')
    expect(await app.sync.takeWayOut('reset')).toEqual({ state: 'off' }); expect(w.cloud.made).toBe(false); expect(await app.has()).toEqual([])
    await app.save('c'); await app.pull(); expect(w.cloud.live()).toBe(1)
  })
  it('a key store that does not keep a new key: nothing is moved', async () => {
    const w = await world(), here = await w.synced(); here.loseKeys(); const app = await here.lost(), before = await here.files()
    here.store.there = false; await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'SYSTEM_STORAGE_UNAVAILABLE' })
    expect(await here.files()).toEqual(before); expect(w.cloud.live()).toBe(2)
  })
  it.each(['request', 'reset'])('cut off at %s: the next pull says what is left, and it goes on from there', async at => {
    const w = await world(), here = await w.synced(); here.loseKeys(); let app = await here.lost()
    w.cloud.net.before = async name => { if (name === at) throw new Error('offline') }
    await expect(app.sync.takeWayOut('reset')).rejects.toMatchObject({ code: 'OFFLINE' }); await app.stop(); w.cloud.net.before = async () => {}
    app = here.start(); expect(await app.pull()).toEqual({ state: 'joining', recovery: false, way: 'reset', kept: false })
    expect(await app.sync.takeWayOut('reset')).toEqual({ state: 'off' }); expect(w.cloud.made).toBe(false); expect(await here.aside()).toHaveLength(1)
  })
  describe('only the recovery code is left', () => {
    const coded = async () => { const w = await world(), here = await w.synced(), app = here.start(); await app.pull(); const { code } = await app.sync.createRecovery(); await app.stop(); return { w, here, code, key: here.store.key } }
    it.each([['a wrong code', (code: string) => code.replace(/[A-Z0-9]/, x => x === '7' ? '8' : '7')], ['not a code', () => 'abc'], ['no answer', (code: string) => code]] as const)('%s ❌ gives up the key: nothing is touched, and the old key opens everything again', async (how, typed) => {
      const { w, here, code, key } = await coded(); here.loseKeys(); let app = await here.lost(); const before = await here.files(), lost = { state: 'lost', way: 'recover', kept: false }
      expect(app.sync.view()).toEqual(lost); w.cloud.net.offline = how === 'no answer'
      await app.sync.takeWayOut('recover').catch(() => undefined)
      await expect(app.sync.recover(typed(code))).rejects.toMatchObject({ code: { 'a wrong code': 'NOT_MEMBER', 'not a code': 'INVALID', 'no answer': 'OFFLINE' }[how] }); w.cloud.net.offline = false
      expect(await here.files()).toEqual(before); expect(w.cloud.members()).toEqual(['here:approved']); await app.pull(); expect(app.sync.view()).toEqual(lost)
      await app.stop(); here.store.key = key; app = here.start(); expect(await app.pull()).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b'])
    })
    it('the right one brings everything back, also after a wrong one, and the old files are kept', async () => {
      const { w, here, code } = await coded(); here.loseKeys(); const app = await here.lost()
      await expect(app.sync.recover('abc')).rejects.toMatchObject({ code: 'INVALID' }); const next = await app.sync.recover(code)
      expect(next.view).toMatchObject({ state: 'ready' }); expect(next.code).not.toBe(code); expect(await app.has()).toEqual(['a', 'b'])
      expect(w.cloud.members()).toEqual(['here:approved']); expect(await here.aside()).toHaveLength(1)
    })
  })
  it('only this device\'s key is lost: signed in and never let in, the key store began anew, and only then the first look at the passwords', async () => {
    const w = await world(), here = await w.synced(), first = here.start(), other = w.computer('other'); let app = other.start(); expect(await app.pull()).toMatchObject({ state: 'joining' }); await app.stop()
    other.loseKeys(); app = await other.lost(); expect(await app.has()).toEqual([]); expect(app.sync.view()).toEqual({ state: 'lost', way: 'join', kept: false })
    // The list opens, and nothing can be added to it: without a way out there it would stay so.
    await expect(app.save('n')).rejects.toMatchObject({ code: 'CANNOT_UNLOCK' }); expect(await app.sync.takeWayOut('join')).toMatchObject({ state: 'joining' })
    await app.save('n'); expect(await w.admit(first, app)).toMatchObject({ state: 'ready' }); expect(await app.has()).toEqual(['a', 'b', 'n'])
  })
})
