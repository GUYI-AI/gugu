import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VaultSync, type SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'
import { VaultError } from '../../../apps/desktop/electron/password-vault/contracts'
import type { WayOut } from '../../../apps/desktop/electron/password-vault/sync-way'

const key = () => randomBytes(32).toString('base64')
const here = 'this-computer', mine = key()
type Status = 'approved' | 'pending' | 'refused'
const device = (deviceId: string, status: Status, publicKey = key()) => ({ deviceId, publicKey, status, scope: status === 'approved' ? 'full' : null, label: null, platform: null, hostKind: null,
  commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null })
const cloud = (devices: ReturnType<typeof device>[], recovery = false) => ({ initialized: true, epoch: 1, revision: '7', rotationRequired: false, recovery, recoveryPublicKey: null, devices, log: [], shares: [], items: [] })

const made: string[] = []
/** A computer that was let in before, on a cloud that answers `rpc`. `opens`: its key opens, and is `mine`. */
async function engine(rpc: SyncRpc, opens = false) {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'gugu-sync-way-')); made.push(folder)
  await writeFile(join(folder, 'sync-device.json'), JSON.stringify({ schema: 2, deviceId: here, publicKey: mine, secret: 'wrapped', revision: '3', versions: {}, merged: true }))
  const untouched = async () => { throw new Error('the passwords here were written to') }
  const sync = new VaultSync({ root: folder, ownerId: randomUUID(), deviceId: here, changed() {}, rpc,
    keys: { verifyPerson: async () => {}, wrap: async () => 'wrapped', unwrap: async () => { if (!opens) throw new VaultError('CANNOT_UNLOCK'); return Buffer.alloc(32) } },
    vault: { syncExport: async () => { throw new VaultError('CANNOT_UNLOCK') }, syncApply: untouched, startEmpty: untouched, setAside: untouched } })
  // Every start tries its key first.
  await sync.refresh().catch(() => undefined)
  return sync
}
async function asked(rpc: SyncRpc, opens = false) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const sync = await engine(async (name, args) => { calls.push({ name, args }); return rpc(name, args) }, opens)
  calls.length = 0
  try { return { way: await sync.wayOut(), calls } } finally { await sync.close() }
}
afterEach(async () => { for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true }) })

describe('the way out for a computer that cannot get at the passwords', () => {
  it.each<[string, unknown, WayOut]>([
    // Nobody can open them any more.
    ['only this computer, let in under a key it no longer has', cloud([device(here, 'approved')]), 'reset'],
    ['only this computer, which asked again and waits', cloud([device(here, 'pending')]), 'reset'],
    ['only this computer, refused by one that is gone since', cloud([device(here, 'refused')]), 'reset'],
    ['no computer at all', cloud([]), 'reset'],
    ['another computer that waits as well', cloud([device(here, 'pending'), device('other', 'pending')]), 'reset'],
    ['another computer that was refused', cloud([device(here, 'pending'), device('other', 'refused')]), 'reset'],
    // Somebody can.
    ['another computer that has them', cloud([device(here, 'approved'), device('other', 'approved')]), 'join'],
    ['another computer that has them, and no row for this one', cloud([device('other', 'approved')]), 'join'],
    ['another computer that has them, and a recovery code', cloud([device(here, 'approved'), device('other', 'approved')], true), 'join'],
    // Only the recovery code can: no computer is there to allow it.
    ['a recovery code and no other computer', cloud([device(here, 'approved')], true), 'recover'],
    ['a recovery code and no computer', cloud([], true), 'recover'],
    ['a recovery code and another computer that only waits', cloud([device(here, 'pending'), device('other', 'pending')], true), 'recover'],
    ['this computer refused, and the other one still there', cloud([device(here, 'refused'), device('other', 'approved')]), 'join'],
    // No Gugu makes one that holds only some entries. It counts as the cloud counts it, which refuses a reset beside it.
    ['another computer let in for some entries only', cloud([device(here, 'approved'), { ...device('other', 'approved'), scope: 'granted' }]), 'join'],
    // The system's key store lost it: the cloud still lists this computer under the very key that is written down here.
    ['only this computer, under the key it cannot open', cloud([device(here, 'approved', mine)]), 'reset'],
    ['the same, and another computer that has them', cloud([device(here, 'approved', mine), device('other', 'approved')]), 'join'],
    ['the same, and a recovery code', cloud([device(here, 'approved', mine)], true), 'recover'],
    // Nothing is there to delete.
    ['no passwords in the cloud', { initialized: false }, 'empty'],
  ])('with a key that does not open: %s', async (_case, answer, way) => {
    expect((await asked(async () => answer)).way).toBe(way)
  })

  it.each<[string, () => unknown]>([
    ['no network', () => { throw new Error('offline') }],
    ['the server fails', () => { throw Object.assign(new Error('boom'), { code: 'XX000' }) }],
    ['this computer is not the account\'s (any more)', () => { throw Object.assign(new Error('not owned'), { code: '42501' }) }],
    ['the server refuses', () => { throw Object.assign(new Error('state'), { code: '55000' }) }],
    ['no answer in the reply', () => null],
    ['a reply cut short: no list of computers', () => ({ ...cloud([]), devices: undefined })],
    ['a reply that does not say whether there is a recovery code', () => ({ ...cloud([device(here, 'approved')]), recovery: undefined })],
    ['a kind of computer this version does not know', () => cloud([device(here, 'approved'), { ...device('other', 'approved'), status: 'suspended' as Status }])],
  ])('knows nothing, and never says that nobody else has them: %s', async (_case, answer) => {
    expect((await asked(async () => answer())).way).toBe('retry')
  })

  it.each<[string, unknown, WayOut]>([
    ['the only one let in', cloud([device(here, 'approved', mine)]), 'restore'],
    ['one of two let in', cloud([device(here, 'approved', mine), device('other', 'approved')]), 'restore'],
    ['waiting for another one', cloud([device(here, 'pending', mine), device('other', 'approved')]), 'join'],
    ['waiting, and nobody is left to let it in', cloud([device(here, 'pending', mine)]), 'reset'],
    ['waiting, and only the recovery code is left', cloud([device(here, 'pending', mine)], true), 'recover'],
    ['let in under another key', cloud([device(here, 'approved'), device('other', 'approved')]), 'join'],
  ])('with a key that opens: %s', async (_case, answer, way) => {
    expect((await asked(async () => answer, true)).way).toBe(way)
  })

  it('asks the cloud each time, once, for who is in the vault and none of the entries', async () => {
    let answer: unknown = cloud([device(here, 'approved')])
    const { calls } = await asked(async () => answer)
    expect(calls).toEqual([{ name: 'password_vault_state', args: { p_device_id: here, p_since: Number.MAX_SAFE_INTEGER, p_log_since: Number.MAX_SAFE_INTEGER } }])
    const sync = await engine(async () => answer)
    expect(await sync.wayOut()).toBe('reset')
    // Another computer was let in meanwhile.
    answer = cloud([device(here, 'approved'), device('other', 'approved')])
    expect(await sync.wayOut()).toBe('join')
    await sync.close()
  })
})
