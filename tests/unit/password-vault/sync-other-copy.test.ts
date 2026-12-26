import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { VaultError, type CredentialInput } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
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
      vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes), startEmpty: () => vault.startEmpty(person) } })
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
  it('uploads what only the file put back holds, and the cloud keeps its own value of the rest', async () => {
    const { base, start, back, cloudHolds } = await computer(), files = join(base, 'never-synced')
    const alone = start(files); await alone.vault.save(person, randomUUID(), login('only', 'here')); await alone.vault.save(person, randomUUID(), login('a', 'a-other')); await alone.stop()
    await back('account', files)
    const app = start(); await app.sync.refresh()
    expect(await passwords(app)).toEqual(['a=a-old', 'b=b-old', 'only=here'])
    expect(await cloudHolds()).toEqual(['a=a-old', 'b=b-old', 'only=here'])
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
    expect(await app.sync.cloudCopy()).toBe('unopened'); expect(await list(app)).toBe('DATA_MISSING')
    keyStore.fails = false; await app.sync.refresh()
    expect(await list(app)).toEqual(['a', 'b']); expect(await edit(app, 'a', 'later')).toBe('saved'); expect(cloud.writes).toEqual(['save'])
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
