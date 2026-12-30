import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { VaultError, type CredentialInput } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { computerName } from '../../../apps/desktop/electron/server/ssh-key-install'
import { HostLocaleStore, installHostLocaleStore } from '../../../apps/desktop/electron/host-locale-store'
import { hash } from '../../../apps/desktop/electron/password-vault/schema'
import { passwordCloud } from './passwordCloud'

/** No file is written in this folder while it is named here, as on a full disk. */
const full = vi.hoisted(() => ({ folder: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
    if (full.folder && String(args[0]).startsWith(full.folder)) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    return fs.writeFile(...args)
  } }
})
const { LocalPasswordVault } = await import('../../../apps/desktop/electron/password-vault/service')
const { VaultSync, syncDirectory } = await import('../../../apps/desktop/electron/password-vault/sync')
type LocalPasswordVault = InstanceType<typeof LocalPasswordVault>
type VaultSync = InstanceType<typeof VaultSync>

// The files of a synced vault are swapped for an older copy or for another vault: nothing old goes over the cloud.
const owner = randomUUID(), person = {}, roots: string[] = [], running: { stop(): Promise<void> }[] = []
afterEach(async () => {
  full.folder = ''
  for (const app of running.splice(0)) await app.stop().catch(() => undefined)
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const login = (name: string, password: string): CredentialInput => ({ origin: `https://${name}.example`, account: name, password })
type App = { vault: LocalPasswordVault; sync: VaultSync; ended: string[]; storage: { ready(): Promise<void> }; stop(): Promise<void> }
const code = (work: Promise<unknown>) => work.then(() => 'saved', (error: { code?: string }) => error.code)
const reference = async ({ vault }: App, name: string) => (await vault.list(person)).find(item => item.origin === `https://${name}.example`)!.reference
const passwords = async ({ vault }: App) => (await vault.syncExport(person)).map(item => `${item.name || item.account}=${item.password}`).sort()
const edit = async (app: App, name: string, password: string) => code(app.vault.save(person, randomUUID(), login(name, password), await reference(app, name)))
/** Its password is not typed again: the one here is kept, and goes to the cloud with the new name. */
const rename = async (app: App, name: string) => code(app.vault.save(person, randomUUID(), { ...login(name, ''), name: 'renamed' }, await reference(app, name)))

/** A computer whose passwords `a` and `b` are synced, a copy of its files from then, and a second computer of the account. */
async function computer() {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-copy-')); roots.push(base)
  const wrapping = randomBytes(32), deviceId = randomUUID(), cloud = passwordCloud(), keyStore = { fails: false }, here = join(base, 'here'), copy = join(base, 'copy')
  const keys = { verifyPerson: async () => {}, wrap: async (bytes: Buffer, binding: string) => JSON.stringify(seal(wrapping, bytes, binding)), unwrap: async (wrapped: string, binding: string) => {
    if (keyStore.fails) throw new VaultError('CANNOT_UNLOCK')
    return unseal(wrapping, JSON.parse(wrapped), binding)
  } }
  const start = (files = here, published: () => Promise<void> = async () => {}): App => {
    const port: { sync?: VaultSync } = {}, ended: string[] = [], storage = { ready: async () => {} }
    const vault = new LocalPasswordVault({ root: join(files, owner), accountId: owner, installationBinding: 'here', assertLocalPerson() {}, assertOwnedLocalAgent() {}, assertPrivateStorageReady: () => storage.ready(),
      acquireFeatureGuard: async () => ({ status: 'ready', signal: new AbortController().signal, assertCurrent() {} }), invalidate: async event => { ended.push(event.reason) }, keys,
      sync: { publish: async change => { await port.sync!.publish(change); await published() }, opened: id => port.sync!.opened(id), wrote: id => port.sync!.wrote(id) } })
    const sync = port.sync = new VaultSync({ root: syncDirectory(files, owner), ownerId: owner, deviceId, keys, changed() {}, rpc: cloud.rpc,
      vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes), startEmpty: () => vault.startEmpty(person), setAside: folder => vault.setAside(person, folder) } })
    const app = { vault, sync, ended, storage, stop: async () => { await vault.dispose(); await sync.close() } }
    running.push(app)
    return app
  }
  const first = start()
  await first.vault.save(person, randomUUID(), login('a', 'a-old')); await first.vault.save(person, randomUUID(), login('b', 'b-old'))
  await first.sync.refresh(); await first.stop()
  await cp(here, copy, { recursive: true })
  const parts = { folder: join(owner, hash(owner)), account: owner, everything: '' }
  return { base, here, copy, cloud, keyStore, start, mark: join(syncDirectory(here, owner), 'synced-vault'), device: join(syncDirectory(here, owner), 'sync-device.json'),
    away: (part: keyof typeof parts) => rm(join(here, part === 'folder' ? parts.folder : owner), { recursive: true }),
    back: async (part: keyof typeof parts, from = copy) => { await rm(join(here, parts[part]), { recursive: true, force: true }); await cp(join(from, parts[part]), join(here, parts[part]), { recursive: true }) },
    second: async () => { const files = join(base, randomUUID()); await cp(copy, files, { recursive: true }); const app = start(files); await app.sync.refresh(); return app },
    /** What any other computer gets. */
    cloudHolds: async () => { cloud.net.offline = false; const files = join(base, randomUUID()); await cp(copy, files, { recursive: true }); const app = start(files); await app.sync.refresh(); return passwords(app) } }
}
/** Files removed and set up anew, all pulled; then the second computer changes `a`, adds `c` and deletes `b`. */
async function changedElsewhere(part: 'folder' | 'account' | 'everything' = 'folder') {
  const pc = await computer(); await pc.away(part)
  const app = pc.start(); await app.sync.refresh()
  expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old'])
  const second = await pc.second()
  expect(await edit(second, 'a', 'a-new')).toBe('saved')
  await second.vault.save(person, randomUUID(), login('c', 'c-new')); await second.vault.delete(person, randomUUID(), await reference(second, 'b'))
  await app.sync.refresh()
  expect(await passwords(app)).toEqual(['a=a-new', 'c=c-new'])
  return { ...pc, app }
}

describe('a synced vault whose files are swapped', () => {
  it.each(['folder', 'account', 'everything'] as const)('while Gugu is open (%s)', async part => {
    const { app, back, cloudHolds } = await changedElsewhere(part)
    await back(part)
    expect(await edit(app, 'a', 'typed')).toBe('REPLACED')
    await app.sync.refresh()
    expect(await passwords(app)).toEqual(['a=a-new', 'c=c-new'])
    expect(await rename(app, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['c=c-new', 'renamed=a-new'])
  })
  it('is not written to, here or in the cloud, before it is merged; what it holds can be used', async () => {
    const { app, back, cloud, cloudHolds } = await changedElsewhere()
    cloud.net.offline = true; await back('folder')
    expect(await edit(app, 'a', 'typed')).toBe('REPLACED')
    const a = await reference(app, 'a'), before = cloud.writes.length
    expect(await rename(app, 'a')).toBe('SYNCING')
    expect(await code(app.vault.save(person, randomUUID(), login('new', 'new'), undefined, { subject: `agent:${randomUUID()}`, level: 'write' }))).toBe('SYNCING')
    expect(await code(app.vault.delete(person, randomUUID(), a))).toBe('SYNCING')
    expect(await code(app.vault.setGrants(person, a, [{ subject: `agent:${randomUUID()}`, level: 'read' }]))).toBe('SYNCING')
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old'])
    expect(await app.vault.releaseForRun(a, 'password', { agentId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID() })).toBe('a-old')
    expect(cloud.writes).toHaveLength(before)
    expect(await cloudHolds()).toEqual(['a=a-new', 'c=c-new'])
  })
  it.each(['killed at once', 'offline until after a restart'] as const)('while Gugu is open, and it is %s', async how => {
    const { app, back, cloud, cloudHolds, device, start } = await changedElsewhere()
    cloud.net.offline = how !== 'killed at once'; await back('folder')
    expect(await edit(app, 'a', 'typed')).toBe('REPLACED')
    const left = await readFile(device)
    await app.stop(); await writeFile(device, left)
    const next = start()
    if (cloud.net.offline) {
      await expect(next.sync.refresh()).rejects.toMatchObject({ code: 'OFFLINE' })
      expect(await rename(next, 'a')).toBe('SYNCING')
      cloud.net.offline = false
    }
    await next.sync.refresh()
    expect(await rename(next, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['c=c-new', 'renamed=a-new'])
  })
  for (const vault of ['an older copy of the same vault', 'another vault']) it.each(['folder', 'account', 'everything'] as const)(`while Gugu is closed: ${vault} (%s)`, async part => {
    const { start, away, back, cloudHolds } = await computer()
    if (vault === 'another vault') await away(part)
    const app = start(); await app.sync.refresh()
    expect(await edit(app, 'a', 'a-new')).toBe('saved')
    await app.vault.delete(person, randomUUID(), await reference(app, 'b')); await app.stop()
    await back(part)
    const next = start()
    // Before the first pull is through.
    if (part !== 'everything') expect(await rename(next, 'a')).toBe('SYNCING')
    await next.sync.refresh()
    expect(await passwords(next)).toEqual(['a=a-new'])
    expect(await rename(next, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['renamed=a-new'])
  })
  it('uploads what only the file put back holds, a password that is another one in the cloud beside the cloud\'s', async () => {
    installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
    const { base, start, back, cloudHolds } = await computer(), files = join(base, 'never-synced')
    const alone = start(files); await alone.vault.save(person, randomUUID(), login('only', 'here')); await alone.vault.save(person, randomUUID(), login('a', 'a-other')); await alone.stop()
    await back('account', files)
    const app = start(); await app.sync.refresh()
    const all = ['a=a-old', `a.example (from ${computerName()})=a-other`, 'b=b-old', 'only=here'].sort()
    expect(await passwords(app)).toEqual(all); expect(await cloudHolds()).toEqual(all)
  })
  it('counts a cloud write whose local one was cut off as another vault too', async () => {
    const { base, here, start, cloudHolds } = await computer(), cut = join(base, 'cut')
    const app = start(here, () => cp(here, cut, { recursive: true })); await app.sync.refresh()
    expect(await edit(app, 'a', 'a-new')).toBe('saved')
    const next = start(cut)
    expect(await passwords(next)).toEqual(['a=a-old', 'b=b-old'])
    await next.sync.refresh()
    expect(await rename(next, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['b=b-old', 'renamed=a-new'])
  })
  // The cloud has the change, this computer could not write it down, and the same password is changed once more.
  const acts = { 'an edit': (app: App) => edit(app, 'a', 'a-new'), 'a deletion': async (app: App) => code(app.vault.delete(person, randomUUID(), await reference(app, 'a'))),
    'who may use it': async (app: App) => code(app.vault.setGrants(person, await reference(app, 'a'), [agent])) }
  const agent = { subject: `agent:${randomUUID()}`, level: 'read' as const }
  describe.each(['the vault', 'the vault, whose storage is not ready', 'the sync state'] as const)('and %s could not be written, without a restart', what => {
    it.each(Object.keys(acts) as (keyof typeof acts)[])('%s', async act => {
      const { here, start, cloud, cloudHolds } = await computer(), state = syncDirectory(here, owner)
      let broken = true
      const app: App = start(here, async () => { if (broken && what !== 'the sync state') app.storage.ready = async () => { throw new VaultError(what === 'the vault' ? 'STORAGE_FAILED' : 'UNAVAILABLE') } }); await app.sync.refresh()
      cloud.net.written = async () => { cloud.net.offline = true; if (what === 'the sync state') full.folder = state }
      expect(await acts[act](app)).toMatch(/STORAGE_FAILED|UNAVAILABLE/)
      cloud.net.written = async () => {}; broken = false; app.storage.ready = async () => {}; full.folder = ''
      // At once, on the older copy that is open here.
      expect(await rename(app, 'a')).toBe('SYNCING')
      cloud.net.offline = false; await app.sync.refresh()
      if (act === 'a deletion') { expect(await passwords(app)).toEqual(['b=b-old']); expect(await cloudHolds()).toEqual(['b=b-old']); return }
      expect(await rename(app, 'a')).toBe('saved')
      expect(await cloudHolds()).toEqual(['b=b-old', `renamed=${act === 'an edit' ? 'a-new' : 'a-old'}`])
      expect((await app.vault.list(person)).find(item => item.name === 'renamed')!.grants).toEqual(act === 'an edit' ? [] : [agent])
    })
  })
  it('and its answer was lost: the next change of the same password is a conflict, not written over it', async () => {
    const { start, cloud, cloudHolds } = await computer(), app = start(); await app.sync.refresh()
    // The pull that follows by itself waits.
    const pull = vi.spyOn(app.sync, 'refresh').mockResolvedValue({ state: 'off' })
    cloud.net.written = async () => { throw new Error('connection lost') }
    expect(await edit(app, 'a', 'a-new')).not.toBe('saved')
    cloud.net.written = async () => {}
    expect(await rename(app, 'a')).toBe('STALE_REFERENCE')
    pull.mockRestore(); await app.sync.refresh()
    expect(await rename(app, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['b=b-old', 'renamed=a-new'])
  })
  it('is pulled from the start when it was swapped while a pull of changes was under way', async () => {
    const { start, away, cloud } = await computer()
    const app = start(); await app.sync.refresh()
    let once = true
    cloud.net.pulled = async () => { if (!once) return; once = false; await app.vault.lock(); await away('folder'); await app.vault.startEmpty(person) }
    await app.sync.refresh(); await app.sync.refresh()
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old'])
  })
})

describe('a synced computer whose password files are gone', () => {
  const list = async ({ vault }: App) => vault.list(person).then(items => items.map(item => item.origin.slice(8, -8)).sort(), (error: { code: string }) => error.code)
  const gone = async () => { const pc = await computer(); await pc.away('folder'); pc.cloud.writes.length = 0; pc.cloud.since.length = 0; return { ...pc, app: pc.start() } }
  it('gets them back from the cloud, asked for once, before anything is said', async () => {
    const { app, cloud } = await gone()
    expect(await list(app)).toBe('DATA_MISSING')
    await app.sync.cloudCopy()
    expect(await list(app)).toEqual(['a', 'b'])
    expect(await edit(app, 'a', 'later')).toBe('saved')
    expect(cloud.writes).toEqual(['save'])
  })
  it('takes what the cloud has into the empty vault: nothing there is changed, and what is not here is not deleted there', async () => {
    const { app, cloud, cloudHolds } = await gone()
    await app.vault.startEmpty(person); expect(await list(app)).toEqual([])
    expect(await code(app.vault.save(person, randomUUID(), login('c', 'too early')))).toBe('SYNCING')
    await app.sync.refresh(); await app.sync.refresh()
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old'])
    expect(cloud.writes).toEqual([]); expect(await cloudHolds()).toEqual(['a=a-old', 'b=b-old'])
  })
  it('gets them back by itself when the cloud can be reached again', async () => {
    const { app, cloud } = await gone(); cloud.net.offline = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(await app.sync.cloudCopy()).toBe('unreached'); expect(await list(app)).toBe('DATA_MISSING')
      const tries = vi.spyOn(app.sync, 'refresh')
      await vi.advanceTimersByTimeAsync(15_000); await tries.mock.results.at(-1)!.value.catch(() => undefined)
      expect(tries).toHaveBeenCalledOnce(); expect(await list(app)).toBe('DATA_MISSING')
      cloud.net.offline = false
      await vi.advanceTimersByTimeAsync(15_000); await tries.mock.results.at(-1)!.value
      expect(await list(app)).toEqual(['a', 'b'])
      const settled = tries.mock.calls.length + 1
      await vi.advanceTimersByTimeAsync(60_000); expect(tries.mock.calls.length).toBeLessThanOrEqual(settled)
    } finally { vi.useRealTimers() }
    expect(cloud.writes).toEqual([])
  })
  it('gets them back by itself when the connection was lost half way', async () => {
    const { app, cloud } = await gone(); let pulls = 0
    // The empty vault is made; the pull that fills it does not come.
    cloud.net.pulled = async () => { if (++pulls === 3) { cloud.net.offline = true; throw new Error('offline') } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const tries = vi.spyOn(app.sync, 'refresh'), settled = () => Promise.allSettled(tries.mock.results.map(result => result.value as Promise<unknown>))
      await app.sync.cloudCopy(); expect(await list(app)).toEqual([])
      await vi.advanceTimersByTimeAsync(30_000); await settled(); expect(await list(app)).toEqual([])
      cloud.net.offline = false; await vi.advanceTimersByTimeAsync(15_000); await settled()
      expect(await list(app)).toEqual(['a', 'b'])
    } finally { vi.useRealTimers() }
  })
  it('gets them back when they went while Gugu is open', async () => {
    const pc = await computer(), app = pc.start(); await app.sync.refresh()
    await app.vault.lock(); await pc.away('folder')
    await app.sync.cloudCopy()
    expect(await list(app)).toEqual(['a', 'b'])
  })
  it.each(['removed', 'gone'] as const)('is told so when the cloud does not have them for it any more (%s), and can start empty', async how => {
    const { app, cloud } = await gone(); cloud.net.offline = true
    expect(await app.sync.cloudCopy()).toBe('unreached')
    cloud.net.offline = false; cloud.net[how] = true
    await app.sync.refresh().catch(() => undefined)
    expect(await app.sync.cloudCopy()).toBe('none'); expect(await list(app)).toBe('DATA_MISSING')
    await app.vault.startEmpty(person)
    expect(await list(app)).toEqual([])
    await app.vault.save(person, randomUUID(), login('new', 'new')).catch(() => undefined)
    expect(cloud.writes).toEqual([])
  })
  it.each(['an answer it does not know', 'no key for it', 'a password that does not open'] as const)('waits, giving nothing up, while the cloud answers and they cannot be opened (%s)', async what => {
    const { app, cloud, device, mark, here } = await gone(), kept = async () => [await readFile(device, 'utf8'), await readFile(mark, 'utf8')], before = await kept()
    cloud.net.answer = answer => what === 'an answer it does not know' ? { ...answer, epoch: 'new' } : what === 'no key for it' ? { ...answer, shares: [] }
      : { ...answer, items: answer.items.map((item, at) => at ? item : { ...item, ciphertext: item.ciphertext && `AAAA${String(item.ciphertext).slice(4)}` }) }
    const tries = vi.spyOn(app.sync, 'refresh')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(await app.sync.cloudCopy()).toBe('unopened'); expect(await list(app)).toBe('DATA_MISSING')
      await vi.advanceTimersByTimeAsync(60_000); expect(tries).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
    expect(await kept()).toEqual(before); expect(await readdir(join(here, owner))).toEqual(['installation.json'])
    cloud.net.answer = answer => answer
    // The next change hint, or a retry.
    await app.sync.refresh()
    expect(await list(app)).toEqual(['a', 'b']); expect(await edit(app, 'a', 'later')).toBe('saved')
  })
  it('waits while the system\'s key store does not answer, and gets them back at the next try', async () => {
    const { app, cloud, keyStore } = await gone(); keyStore.fails = true
    await expect(app.sync.cloudCopy()).rejects.toMatchObject({ code: 'SYSTEM_STORAGE_UNAVAILABLE' }); expect(await list(app)).toBe('DATA_MISSING')
    // The page reads again.
    keyStore.fails = false; await app.sync.cloudCopy()
    expect(await list(app)).toEqual(['a', 'b']); expect(await edit(app, 'a', 'later')).toBe('saved'); expect(cloud.writes).toEqual(['save'])
  })
  it.each(['never joined', 'was removed'] as const)('that %s can start empty while the key store does not answer', async how => {
    const pc = await computer()
    if (how === 'never joined') { await rm(pc.device); pc.cloud.net.offline = true }
    else pc.cloud.net.removed = true
    const first = pc.start(); await first.sync.refresh().catch(() => undefined); await first.stop()
    expect(JSON.parse(await readFile(pc.device, 'utf8'))).not.toHaveProperty('trusted')
    await pc.away('folder'); pc.keyStore.fails = true
    expect(await pc.start().sync.cloudCopy()).toBe('none')
  })
  it('that never joined the sync does not ask the cloud', async () => {
    const pc = await computer(); await rm(pc.here, { recursive: true })
    const first = pc.start(); await first.vault.list(person); await first.stop(); await pc.away('folder')
    const app = pc.start()
    pc.cloud.since.length = 0
    expect(await app.sync.cloudCopy()).toBe('none'); expect(await list(app)).toBe('DATA_MISSING')
    expect(pc.cloud.since).toEqual([])
  })
})

describe('a cloud that says there is nothing', () => {
  const pull = (app: App) => app.sync.refresh().then(view => view.state, (error: { code: string }) => error.code)
  it.each(['once', 'twice'] as const)('wrongly, %s: the computer is in the sync as before, and after a restart', async times => {
    const { start, cloud, cloudHolds } = await computer(), app = start(); await app.sync.refresh()
    cloud.net.gone = true; await pull(app); if (times === 'twice') await pull(app)
    cloud.net.gone = false
    expect(await pull(app)).toBe('ready'); expect(await edit(app, 'a', 'later')).toBe('saved'); await app.stop()
    const next = start(); expect(await pull(next)).toBe('ready'); expect(await edit(next, 'b', 'later')).toBe('saved')
    expect(await cloudHolds()).toEqual(['a=later', 'b=later'])
  })
  it('wrongly, while the files are gone: they come back', async () => {
    const pc = await computer(); await pc.away('folder'); const app = pc.start()
    pc.cloud.net.gone = true; expect(await app.sync.cloudCopy()).toBe('none')
    pc.cloud.net.gone = false; expect(await pull(app)).toBe('ready')
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old'])
  })
  it('and then gives an answer it does not know: the last one counts, and nothing is offered on the first', async () => {
    const pc = await computer(); await pc.away('folder'); const app = pc.start()
    pc.cloud.net.gone = true; expect(await app.sync.cloudCopy()).toBe('none')
    pc.cloud.net.gone = false; pc.cloud.net.answer = answer => ({ ...answer, epoch: 'new' }); expect(await pull(app)).toBe('INVALID')
    expect(await app.sync.cloudCopy()).toBe('unopened')
  })
  it('wrongly, twice, and the person starts empty and saves one: the cloud\'s come back, and the new one is there and here', async () => {
    const pc = await computer(); await pc.away('folder'); const app = pc.start()
    pc.cloud.net.gone = true; expect(await app.sync.cloudCopy()).toBe('none'); await pull(app); expect(await app.sync.cloudCopy()).toBe('none')
    await app.vault.startEmpty(person); expect(await code(app.vault.save(person, randomUUID(), login('new', 'new')))).toBe('saved'); await pull(app)
    pc.cloud.net.gone = false; expect(await pull(app)).toBe('ready')
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old', 'new=new'])
    await app.stop(); const next = pc.start(); expect(await pull(next)).toBe('ready'); expect(await edit(next, 'new', 'later')).toBe('saved')
    expect(await pc.cloudHolds()).toEqual(['a=a-old', 'b=b-old', 'new=later'])
  })
  it.each(['in the same run', 'after a restart'] as const)('rightly, and its answer to the new copy made from here was lost: it is known as this computer\'s own (%s)', async when => {
    const { start, cloud, mark } = await computer(); let app = start(); await app.sync.refresh()
    cloud.reset(); cloud.net.written = async () => { throw new Error('connection lost') }
    expect(await pull(app)).toBe('OFFLINE'); cloud.net.written = async () => {}
    // Not written with what it knew before.
    expect(await code(app.vault.save(person, randomUUID(), login('c', 'early')))).not.toBe('saved'); expect(cloud.writes.length).toBe(2)
    if (when === 'after a restart') { await app.stop(); app = start() }
    expect(await pull(app)).toBe('ready'); expect(await edit(app, 'a', 'later')).toBe('saved')
    // Written with the key that is there: another run opens it.
    await app.stop(); await rm(mark); const next = start()
    expect(await pull(next)).toBe('ready'); expect(await passwords(next)).toEqual(['a=later', 'b=b-old']); expect(cloud.live()).toBe(2)
  })
})

describe('a synced vault whose files stay', () => {
  it('is in the cloud again when nothing is there any more, and goes on syncing', async () => {
    const { start, cloud, here } = await computer(), app = start(); await app.sync.refresh()
    cloud.reset()
    expect((await app.sync.refresh()).state).toBe('ready')
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old']); expect(await edit(app, 'a', 'later')).toBe('saved')
    expect(cloud.live()).toBe(2)
    // What is there now opens with the key that is there, not with the old one this run still had.
    await app.stop(); const next = start(); expect((await next.sync.refresh()).state).toBe('ready')
    expect(await edit(next, 'b', 'later')).toBe('saved')
    await rm(join(here, owner, hash(owner)), { recursive: true }); await next.stop(); const last = start()
    expect(await last.sync.cloudCopy()).toBe('unopened'); expect(await passwords(last)).toEqual(['a=later', 'b=later'])
  })
  it('pulls only what changed, after its own saves, a refused one, a lock and a restart', async () => {
    const { start, cloud } = await computer()
    cloud.since.length = 0
    for (const password of ['1', '2']) {
      const app = start(); await app.sync.refresh()
      expect(await edit(app, 'a', password)).toBe('saved'); expect(await edit(app, 'b', password)).toBe('saved')
      cloud.net.offline = true; expect(await edit(app, 'a', 'offline')).not.toBe('saved'); cloud.net.offline = false
      await app.vault.lock(); expect(await passwords(app)).toEqual([`a=${password}`, `b=${password}`])
      await app.sync.refresh(); await app.stop()
    }
    expect(cloud.since).not.toContain(0)
  })
  it('is merged once after an update from a Gugu that did not note it: nothing here changes', async () => {
    const { start, cloud, mark } = await computer()
    await rm(mark); cloud.since.length = 0
    const app = start(), before = await app.vault.list(person), [a] = before
    const [used] = await Promise.all([app.vault.releaseForRun(a!.reference, 'password', { agentId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID() }), app.sync.refresh()])
    expect(used).toBe('a-old')
    expect(cloud.since).toContain(0)
    expect(await app.vault.list(person)).toEqual(before)
    expect(app.ended).toEqual([])
    await app.sync.refresh(); await app.stop(); cloud.since.length = 0
    await start().sync.refresh()
    expect(cloud.since).not.toContain(0)
  })
  it('is merged again after an older Gugu wrote it', async () => {
    const { start, cloud, mark, cloudHolds } = await computer(), noted = await readFile(mark)
    const older = start(); await older.sync.refresh(); expect(await edit(older, 'a', 'a-older-gugu')).toBe('saved'); await older.stop()
    await writeFile(mark, noted); cloud.since.length = 0
    const app = start(); await app.sync.refresh()
    expect(cloud.since).toContain(0)
    expect(await rename(app, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['b=b-old', 'renamed=a-older-gugu'])
  })
})

describe('the same website and account, saved here and in the cloud', () => {
  type Entry = Partial<CredentialInput> & { grants?: { subject: string; level: 'read' | 'write' }[] }
  const agent = () => `agent:${randomUUID()}`, pull = (app: App) => app.sync.refresh().then(view => view.state, (error: { code: string }) => error.code)
  const field = (name: string, value: string, secret = true) => ({ id: randomUUID(), name, value, secret })
  const add = async (app: App, { grants, ...entry }: Entry) => {
    const { reference } = await app.vault.save(person, randomUUID(), { ...login('site', 'one'), ...entry })
    if (grants) await app.vault.setGrants(person, reference, grants)
  }
  const all = async (app: App) => (await app.vault.syncExport(person)).filter(item => !['https://a.example', 'https://b.example'].includes(item.origin))
  const names = async (app: App) => (await all(app)).map(item => `${item.name}=${item.password || item.fields[0]?.value}`).sort()
  /** `there` is in the cloud; `here` was saved on this computer after it started empty. Then they meet. */
  async function computers(there: Entry[], label: string | null = 'Desk', language = 'en-US') {
    installHostLocaleStore(new HostLocaleStore(() => [language]))
    const pc = await computer(), { net } = pc.cloud
    net.answer = answer => ({ ...answer, devices: (answer.devices as object[]).map(device => ({ ...device, label })) })
    let app = pc.start(); await app.sync.refresh(); for (const entry of there) await add(app, entry)
    /** Its files are gone, and it goes on without the cloud. */
    const anew = async (here: Entry[]) => {
      await app.stop(); await pc.away('folder'); app = pc.start(); net.gone = true; await pull(app); await app.vault.startEmpty(person)
      for (const entry of here) await add(app, entry)
      net.gone = false; pc.cloud.writes.length = 0
      return app
    }
    const other = async () => { const files = join(pc.base, randomUUID()); await cp(pc.copy, files, { recursive: true }); const next = pc.start(files); await next.sync.refresh(); return next }
    return { ...pc, anew, restart: async () => { await app.stop(); return app = pc.start() }, inCloud: async () => names(await other()), other }
  }
  /** After one meeting: what is here, which is what every other computer gets. */
  async function met(there: Entry[], here: Entry[], label?: string | null, language?: string) {
    const world = await computers(there, label, language), app = await world.anew(here)
    expect(await pull(app)).toBe('ready')
    const result = await names(app); expect(await world.inCloud()).toEqual(result)
    return { ...world, app, result }
  }

  it('is one entry where it is the same: the cloud\'s name, and the Agents and websites of both', async () => {
    const [both, onlyThere, onlyHere] = [agent(), agent(), agent()]
    const { app, result, other } = await met(
      [{ name: 'Work', fields: [field('key', 'k'), field('note', 'n', false)], sites: ['https://one.example'], grants: [{ subject: both, level: 'read' }, { subject: onlyThere, level: 'write' }] }],
      [{ name: 'Mine', fields: [field('note', 'n', false), field('key', 'k')], sites: ['https://two.example'], grants: [{ subject: both, level: 'write' }, { subject: onlyHere, level: 'read' }] }])
    expect(result).toEqual(['Work=one'])
    for (const at of [app, await other()]) {
      const [entry] = await all(at)
      expect(entry.sites).toEqual(['https://one.example', 'https://two.example'])
      expect(entry.grants).toEqual([{ subject: both, level: 'read' }, { subject: onlyThere, level: 'write' }, { subject: onlyHere, level: 'read' }])
    }
  })
  const different: Record<string, [Entry, Entry]> = {
    'password': [{}, { password: 'two' }], 'secrecy of the account': [{}, { accountSecret: true }], 'value of a field': [{ fields: [field('key', '1')] }, { fields: [field('key', '2')] }],
    'name of a field': [{ fields: [field('key', '1')] }, { fields: [field('token', '1')] }], 'secrecy of a field': [{ fields: [field('key', '1')] }, { fields: [field('key', '1', false)] }], 'number of fields': [{}, { fields: [field('key', '1')] }],
  }
  it.each(Object.keys(different))('stays two where they differ in the %s, and the one from here says so', async what => {
    const [there, here] = different[what], { app, cloud } = await met([{ name: 'Work', ...there }], [{ name: 'Work', ...here }])
    expect((await all(app)).map(item => item.name).sort()).toEqual(['Work', 'Work (from Desk)']); expect(cloud.writes).toEqual(['save'])
  })
  it('keeps both names where they are called differently', async () => {
    expect((await met([{ name: 'Work' }], [{ name: 'Private', password: 'two' }])).result).toEqual(['Private=two', 'Work=one'])
  })
  it('names one without a name by its website, in the language here, and by the system where the computer has no name', async () => {
    expect((await met([{}], [{ password: 'two' }], '办公室电脑', 'zh-CN')).result).toEqual(['=one', 'site.example（来自 办公室电脑）=two'])
    expect((await met([{}], [{ password: 'two' }], null)).result).toEqual(['=one', `site.example (from ${computerName()})=two`])
  })
  it('keeps the whole addition in a name of 200, and cuts no character', async () => {
    const name = `${'n'.repeat(186)}👩‍💻${'n'.repeat(9)}`, { app } = await met([{ name }], [{ name, password: 'two' }])
    const [added] = (await all(app)).filter(item => item.password === 'two')
    expect(name).toHaveLength(200); expect(added.name).toBe(`${'n'.repeat(186)} (from Desk)`)
  })
  it('is compared with each of several in the cloud', async () => {
    expect((await met([{ name: 'A' }, { name: 'B', password: 'two' }, { name: 'C', password: 'three' }], [{ name: 'Mine' }, { name: 'Mine too', password: 'two' }])).result).toEqual(['A=one', 'B=two', 'C=three'])
  })
  it('takes what several here add to the same one', async () => {
    const [x, y] = [agent(), agent()], { app } = await met([{ name: 'A' }], [{ name: 'P', grants: [{ subject: x, level: 'read' }] }, { name: 'Q', grants: [{ subject: y, level: 'read' }] }])
    expect((await all(app)).map(item => item.grants.map(grant => grant.subject).sort())).toEqual([[x, y].sort()])
  })
  it('again and again: what was kept before is known by what it holds, and another one is numbered', async () => {
    const world = await met([{ name: 'Work' }], [{ name: 'Work', password: 'two' }]), kept = ['Work (from Desk)=two', 'Work=one']
    expect(world.result).toEqual(kept)
    // Set up anew with nothing here.
    let app = await world.anew([]); await pull(app); expect(await names(app)).toEqual(kept)
    // The same one saved again.
    app = await world.anew([{ name: 'Work', password: 'two' }]); await pull(app); expect(await names(app)).toEqual(kept); expect(world.cloud.writes).toEqual([])
    app = await world.anew([{ name: 'Work', password: 'three' }]); await pull(app)
    expect(await names(app)).toEqual(['Work (from Desk) (2)=three', ...kept]); expect(await world.inCloud()).toEqual(['Work (from Desk) (2)=three', ...kept])
    app = await world.anew([{ name: 'Work', password: 'four' }, { name: 'Work', password: 'five' }]); await pull(app)
    expect((await all(app)).map(item => item.name).sort()).toEqual(['Work', 'Work (from Desk)', 'Work (from Desk) (2)', 'Work (from Desk) (3)', 'Work (from Desk) (4)'].sort())
  })
  it('numbers a long name too, after the whole addition', async () => {
    const name = '名'.repeat(200), end = '（来自 办公室电脑）', named = (password: string) => [{ name, password }]
    const world = await met(named('one'), named('two'), '办公室电脑', 'zh-CN'), app = await world.anew(named('three')); await pull(app)
    const has = Object.fromEntries((await all(app)).map(item => [item.password, item.name]))
    expect(has).toEqual({ one: name, two: name.slice(end.length) + end, three: `${name.slice(end.length + 3)}${end}(2)` })
    for (const kept of Object.values(has)) expect(kept).toHaveLength(200)
  })
  it('a key without an account is known again too', async () => {
    const key = (value: string) => ({ name: 'API', account: '', password: '', fields: [field('key', value)] })
    const world = await met([key('1')], [key('2')]); expect(world.result).toEqual(['API (from Desk)=2', 'API=1'])
    const app = await world.anew([key('2')]); await pull(app); expect(await names(app)).toEqual(world.result); expect(world.cloud.writes).toEqual([])
  })
  it.each(['websites', 'Agents'] as const)('stays two where together they have more %s than an entry may: every computer goes on', async what => {
    const some = (from: string, count: number): Entry => what === 'websites' ? { sites: Array.from({ length: count }, (_, at) => `https://${from}${at}.example`) } : { grants: Array.from({ length: count }, () => ({ subject: agent(), level: 'read' as const })) }
    const [there, here] = what === 'websites' ? [40, 25] : [1000, 25]
    const { app, result, other } = await met([{ name: 'Work', ...some('x', there) }], [{ name: 'Work', ...some('y', here) }])
    expect(result).toEqual(['Work (from Desk)=one', 'Work=one'])
    for (const at of [app, await other()]) { expect(await pull(at)).toBe('ready'); expect(await edit(at, 'a', 'later')).toBe('saved') }
  })
  it.each(['its answer was lost', 'this computer did not write it down'] as const)('cut off after the cloud took the name (%s): the same name on both sides, once', async how => {
    const world = await computers([{ name: 'Work' }]); let app = await world.anew([{ name: 'Work', password: 'two' }])
    if (how === 'its answer was lost') world.cloud.net.written = async () => { throw new Error('connection lost') }
    else vi.spyOn(app.vault, 'syncApply').mockImplementation(async (_, changes) => { if (changes.some(change => change.value?.name === 'Work (from Desk)')) throw new Error('killed') })
    expect(await pull(app)).not.toBe('ready'); world.cloud.net.written = async () => {}
    app = await world.restart(); expect(await pull(app)).toBe('ready')
    const both = ['Work (from Desk)=two', 'Work=one']; expect(await names(app)).toEqual(both); expect(await world.inCloud()).toEqual(both)
    expect(world.cloud.writes).toEqual(['save'])
    // A later edit here keeps it.
    const { reference } = (await app.vault.list(person)).find(item => item.name === 'Work (from Desk)')!
    await app.vault.save(person, randomUUID(), login('site', 'three'), reference); expect(await world.inCloud()).toEqual(['Work (from Desk)=three', 'Work=one'])
  })
  it('thirty of them', async () => {
    const thirty = (password: string) => Array.from({ length: 30 }, (_, at) => ({ ...login(`s${at}`, password), name: `S${at}` }))
    const { app, result } = await met(thirty('one'), thirty('two'))
    expect(result).toHaveLength(60); expect(new Set(result.map(name => name.split('=')[0])).size).toBe(60)
    expect(await pull(app)).toBe('ready')
  })
})
