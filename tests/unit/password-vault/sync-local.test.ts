import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { LocalPasswordVault } from '../../../apps/desktop/electron/password-vault/service'
import { VaultError, type VaultDependencies, type VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import type { SyncChange } from '../../../apps/desktop/electron/password-vault/management'
import { VaultSync, syncDirectory, type SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'

// #2481: the local vault publishes each change to the sync engine before committing it, and applies pulled changes.
const owner = randomUUID(), person = {}
const roots: string[] = [], vaults: LocalPasswordVault[] = []
afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.dispose().catch(() => undefined)
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function fixture(publish: (change: SyncChange) => Promise<void>, root?: string) {
  root ??= await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-sync-')); roots.push(root)
  const wrappingKey = randomBytes(32), invalidate = vi.fn(async () => undefined)
  const keys: VaultKeyProtector = { verifyPerson: async () => undefined,
    wrap: async (key, binding) => JSON.stringify(seal(wrappingKey, key, binding)), unwrap: async (wrapped, binding) => unseal(wrappingKey, JSON.parse(wrapped), binding) }
  const dependencies: VaultDependencies = { root: join(root, owner), accountId: owner, installationBinding: randomUUID(),
    assertLocalPerson: context => { if (context !== person) throw new Error('forged principal') }, assertPrivateStorageReady: async () => undefined,
    acquireFeatureGuard: async () => ({ status: 'ready' as const, signal: new AbortController().signal, assertCurrent() {} }),
    invalidate, keys, sync: { publish } }
  const vault = new LocalPasswordVault(dependencies); vaults.push(vault)
  return { vault, invalidate, keys, root }
}
async function syncFixture(rpc: SyncRpc) {
  const { vault, keys, root } = await fixture(async () => {})
  return new VaultSync({ root: syncDirectory(root, owner), ownerId: owner, deviceId: 'fixture-device', keys, changed() {},
    rpc, vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes) } })
}
const input = (password: string) => ({ origin: 'https://github.com', account: 'me@example.com', password })

describe('local vault ↔ sync engine', () => {
  it('publishes the full value before committing; a refused publish leaves the vault unchanged', async () => {
    const published: SyncChange[] = []
    let refuse = false
    const { vault } = await fixture(async change => { if (refuse) throw new VaultError('STALE_REFERENCE'); published.push(structuredClone(change)) })
    const saved = await vault.save(person, randomUUID(), input('first'))
    expect(published).toEqual([{ kind: 'save', id: saved.reference.id, value: { ...input('first'), name: '', accountSecret: false, fields: [], grants: [], sites: [] } }])
    refuse = true
    await expect(vault.save(person, randomUUID(), input('second'), saved.reference)).rejects.toMatchObject({ code: 'STALE_REFERENCE' })
    expect((await vault.reveal(person, saved.reference)).password).toBe('first')
    await expect(vault.setGrants(person, saved.reference, [{ subject: `agent:${randomUUID()}`, level: 'read' }])).rejects.toMatchObject({ code: 'STALE_REFERENCE' })
    expect((await vault.list(person))[0]!.grants).toEqual([])
    await expect(vault.delete(person, randomUUID(), saved.reference)).rejects.toMatchObject({ code: 'STALE_REFERENCE' })
    expect(await vault.list(person)).toHaveLength(1)
    refuse = false
    await vault.delete(person, randomUUID(), saved.reference)
    expect(published.at(-1)).toEqual({ kind: 'delete', id: saved.reference.id })
  })
  it('applies pulled changes: adds, edits with a new local version, deletes, and revokes in-flight references', async () => {
    const { vault, invalidate } = await fixture(async () => {})
    const saved = await vault.save(person, randomUUID(), input('local'))
    const remote = randomUUID()
    await vault.syncApply(person, [{ id: remote, value: { ...input('remote'), origin: 'https://mail.example.com', name: '', accountSecret: false, fields: [], grants: [], sites: [] } },
      { id: saved.reference.id, value: { ...input('edited elsewhere'), name: '', accountSecret: false, fields: [], grants: [], sites: [] } }])
    const listed = await vault.list(person)
    expect(listed.map(item => item.reference.id).sort()).toEqual([saved.reference.id, remote].sort())
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ reason: 'edit', credentialId: saved.reference.id }))
    await expect(vault.reveal(person, saved.reference)).rejects.toMatchObject({ code: 'STALE_REFERENCE' })
    const edited = listed.find(item => item.reference.id === saved.reference.id)!
    expect(edited.reference.version).toBe(saved.reference.version + 1)
    expect((await vault.reveal(person, edited.reference)).password).toBe('edited elsewhere')
    expect((await vault.syncExport(person)).map(item => item.password).sort()).toEqual(['edited elsewhere', 'remote'])
    await vault.syncApply(person, [{ id: remote }])
    expect((await vault.list(person)).map(item => item.reference.id)).toEqual([saved.reference.id])
    expect(() => vault.syncApply({}, [{ id: saved.reference.id }])).toThrow()
  })
  it('keeps its own state outside the vault root, so a first vault can still be created after sync started', async () => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'gugu-vault-dir-'))
    const { vault, keys } = await fixture(async () => {}, directory)
    // The engine writes its device key first (the cloud is unreachable here), before the vault exists.
    const sync = new VaultSync({ root: syncDirectory(directory, owner), ownerId: owner, deviceId: randomUUID(), keys, changed() {},
      rpc: async () => { throw new Error('offline') }, vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes) } })
    await expect(sync.refresh()).rejects.toMatchObject({ code: 'OFFLINE' })
    await vault.save(person, randomUUID(), input('first'))
    expect(await vault.list(person)).toHaveLength(1)
    sync.dispose()
  })

  it('leaves an empty local vault off when the account has no vault yet', async () => {
    const rpc = vi.fn<SyncRpc>().mockResolvedValue({ initialized: false })
    const sync = await syncFixture(rpc)
    try {
      await expect(sync.refresh()).resolves.toEqual({ state: 'off' })
      expect(rpc).toHaveBeenCalledExactlyOnceWith('password_vault_state', {
        p_device_id: 'fixture-device', p_since: 0, p_log_since: 0,
      })
    } finally {
      await sync.close()
    }
  })

  it('pulls every password again once the local vault was emptied behind it, and only then', async () => {
    // The account's vault in the cloud, as its functions keep it for one device.
    let device: Record<string, unknown> | undefined, revision = 0
    const log: unknown[] = [], shares: unknown[] = [], items = new Map<string, Record<string, unknown>>(), since: unknown[] = []
    const rpc: SyncRpc = async (name, args) => {
      if (name === 'password_vault_initialize') {
        device = { deviceId: args.p_device_id, publicKey: args.p_public_key, status: 'approved', scope: 'full', label: null, platform: null, hostKind: null, commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null }
        log.push(args.p_entry); shares.push({ itemId: null, epoch: 1, sealed: args.p_sealed_key }); return {}
      }
      if (name === 'password_vault_save') {
        items.set(String(args.p_item_id), { itemId: args.p_item_id, version: String(Number(args.p_expected_version) + 1), epoch: 1, wrappedKey: args.p_wrapped_key, ciphertext: args.p_ciphertext, deleted: false, revision: String(++revision) })
        return { version: items.get(String(args.p_item_id))!.version, revision: String(revision) }
      }
      if (!device) return { initialized: false }
      since.push(args.p_since)
      return { initialized: true, epoch: 1, revision: String(revision), rotationRequired: false, recovery: false, recoveryPublicKey: null, devices: [device],
        log: log.slice(Number(args.p_log_since)), shares, items: [...items.values()].filter(item => Number(item.revision) > Number(args.p_since)) }
    }
    const { vault, keys, root } = await fixture(async () => {}), deviceId = randomUUID(), unwrap = keys.unwrap
    /** The App starts: the vault's files as they are, and the sync that remembers what it pulled. */
    const start = async (open = vault) => {
      const sync = new VaultSync({ root: syncDirectory(root, owner), ownerId: owner, deviceId, keys, changed() {}, rpc,
        vault: { syncExport: () => open.syncExport(person), syncApply: changes => open.syncApply(person, changes) } })
      since.length = 0
      expect((await sync.refresh()).state).toBe('ready'); await sync.refresh(); await sync.close()
      return [...since]
    }
    await vault.save(person, randomUUID(), input('kept'))
    await start()
    expect(await start()).toEqual([1, 1])
    // A vault that cannot be opened for a while is not an empty one, and does not stop the sync.
    const closed = vi.spyOn(keys, 'unwrap').mockImplementation(async (wrapped, binding) => { if (binding.includes('gugu-password-vault')) throw new VaultError('CANNOT_UNLOCK'); return unwrap(wrapped, binding) })
    await vault.lock()
    expect(await start()).toEqual([1, 1])
    closed.mockRestore()
    await vault.dispose(); await rm(join(root, owner), { recursive: true })
    const { vault: anew } = await fixture(async () => {}, root)
    expect(await start(anew)).toEqual([0, 1])
    expect((await anew.syncExport(person)).map(item => item.password)).toEqual(['kept'])
    expect(await start(anew)).toEqual([1, 1])
  })

  it('requests membership once and reflects a later refusal from the account vault', async () => {
    const remote = {
      initialized: true, epoch: 1, revision: '0', rotationRequired: false, recovery: true,
      recoveryPublicKey: null, log: [], shares: [], items: [],
    }
    const rpc = vi.fn<SyncRpc>().mockResolvedValueOnce({ ...remote, devices: [] }).mockResolvedValueOnce(null)
    const sync = await syncFixture(rpc)
    try {
      await expect(sync.refresh()).resolves.toEqual({ state: 'joining', recovery: true })
      expect(rpc.mock.calls.map(([name]) => name)).toEqual(['password_vault_state', 'password_vault_request'])
      const device = {
        deviceId: 'fixture-device', publicKey: rpc.mock.calls[1][1].p_public_key, label: null, platform: null,
        hostKind: null, scope: null, commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null,
      }
      rpc.mockClear()
      rpc.mockResolvedValueOnce({ ...remote, devices: [{ ...device, status: 'pending' }] })
      rpc.mockResolvedValueOnce({ ...remote, devices: [{ ...device, status: 'refused' }] })

      await expect(sync.refresh()).resolves.toEqual({ state: 'joining', recovery: true })
      await expect(sync.refresh()).resolves.toEqual({ state: 'refused', recovery: true })
      expect(rpc.mock.calls.map(([name]) => name)).toEqual(['password_vault_state', 'password_vault_state'])
    } finally {
      await sync.close()
    }
  })
})
