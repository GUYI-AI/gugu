import { afterEach, describe, expect, it } from 'vitest'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { LocalPasswordVault } from '../../../apps/desktop/electron/password-vault/service'
import { VaultError, type CredentialInput } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { hash } from '../../../apps/desktop/electron/password-vault/schema'
import { VaultSync, syncDirectory } from '../../../apps/desktop/electron/password-vault/sync'
import { passwordCloud } from './passwordCloud'

// The files of a synced vault are swapped for an older copy or for another vault: nothing old goes over the cloud.
const owner = randomUUID(), person = {}, roots: string[] = [], running: { stop(): Promise<void> }[] = []
afterEach(async () => {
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
  const wrapping = randomBytes(32), deviceId = randomUUID(), cloud = passwordCloud(), here = join(base, 'here'), copy = join(base, 'copy')
  const keys = { verifyPerson: async () => {}, wrap: async (bytes: Buffer, binding: string) => JSON.stringify(seal(wrapping, bytes, binding)), unwrap: async (wrapped: string, binding: string) => unseal(wrapping, JSON.parse(wrapped), binding) }
  const start = (files = here, published: () => Promise<void> = async () => {}): App => {
    const port: { sync?: VaultSync } = {}, ended: string[] = [], storage = { ready: async () => {} }
    const vault = new LocalPasswordVault({ root: join(files, owner), accountId: owner, installationBinding: 'here', assertLocalPerson() {}, assertOwnedLocalAgent() {}, assertPrivateStorageReady: () => storage.ready(),
      acquireFeatureGuard: async () => ({ status: 'ready', signal: new AbortController().signal, assertCurrent() {} }), invalidate: async event => { ended.push(event.reason) }, keys,
      sync: { publish: async change => { await port.sync!.publish(change); await published() }, opened: id => port.sync!.opened(id), wrote: id => port.sync!.wrote(id) } })
    const sync = port.sync = new VaultSync({ root: syncDirectory(files, owner), ownerId: owner, deviceId, keys, changed() {}, rpc: cloud.rpc,
      vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes) } })
    const app = { vault, sync, ended, storage, stop: async () => { await vault.dispose(); await sync.close() } }
    running.push(app)
    return app
  }
  const first = start()
  await first.vault.save(person, randomUUID(), login('a', 'a-old')); await first.vault.save(person, randomUUID(), login('b', 'b-old'))
  await first.sync.refresh(); await first.stop()
  await cp(here, copy, { recursive: true })
  const parts = { folder: join(owner, hash(owner)), account: owner, everything: '' }
  return { base, here, copy, cloud, start, mark: join(syncDirectory(here, owner), 'synced-vault'), device: join(syncDirectory(here, owner), 'sync-device.json'),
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
  it.each([['an edit', 'STORAGE_FAILED'], ['an edit', 'UNAVAILABLE'], ['who may use it', 'STORAGE_FAILED'], ['who may use it', 'UNAVAILABLE']] as const)('is merged again when the cloud has %s and the write here failed (%s), without a restart', async (what, failure) => {
    const { here, start, cloudHolds } = await computer(), agent = { subject: `agent:${randomUUID()}`, level: 'read' as const }
    let broken = true
    const app: App = start(here, async () => { if (broken) app.storage.ready = async () => { throw new VaultError(failure) } }); await app.sync.refresh()
    const failed = what === 'an edit' ? await edit(app, 'a', 'a-new') : await code(app.vault.setGrants(person, await reference(app, 'a'), [agent]))
    expect(failed).toBe(what === 'an edit' ? 'STORAGE_FAILED' : failure)
    broken = false; app.storage.ready = async () => {}
    // At once, on the older copy that is open here.
    expect(await rename(app, 'a')).toBe('SYNCING')
    await app.sync.refresh()
    expect(await rename(app, 'a')).toBe('saved')
    expect(await cloudHolds()).toEqual(['b=b-old', `renamed=${what === 'an edit' ? 'a-new' : 'a-old'}`])
    expect((await app.vault.list(person)).find(item => item.name === 'renamed')!.grants).toEqual(what === 'an edit' ? [] : [agent])
  })
  it.each(['STORAGE_FAILED', 'UNAVAILABLE'] as const)('does not bring back one deleted in the cloud whose deletion here failed (%s), without a restart', async failure => {
    const { here, start, cloudHolds } = await computer()
    let broken = true
    const app: App = start(here, async () => { if (broken) app.storage.ready = async () => { throw new VaultError(failure) } }); await app.sync.refresh()
    expect(await code(app.vault.delete(person, randomUUID(), await reference(app, 'a')))).toBe(failure)
    broken = false; app.storage.ready = async () => {}
    // It is still in the copy that is open here.
    expect(await rename(app, 'a')).toBe('SYNCING')
    await app.sync.refresh()
    expect(await passwords(app)).toEqual(['b=b-old'])
    expect(await cloudHolds()).toEqual(['b=b-old'])
  })
})

describe('a synced vault whose files stay', () => {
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
