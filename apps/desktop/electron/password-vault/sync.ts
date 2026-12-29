import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { computerName } from '../server/ssh-key-install'
import { hostCopy } from '../host-locale-store'
import { hostText } from '../../shared/host-localization'
import { VaultError, type VaultKeyProtector } from './contracts'
import type { SyncChange, SyncValue } from './management'
import * as c from './sync-crypto'
import { joined, nameFrom, sameLogin, shownName } from './sync-merge'
import { RECOVERY_SIGNER, parseSnapshot, snapshotText, verifyLog, writeEntry, type Member, type MemberSnapshot } from './sync-members'

/**
 * End-to-end encrypted sync of one account's vault across its devices (SYNC.md). The cloud holds ciphertext only; this
 * engine holds the device key, opens the vault key from its share, and moves items between the cloud and the local vault.
 * Local writes publish here first (inside the vault's queue), so publish never waits for refresh; refresh applies pulled
 * items through the vault's own queue.
 */
type SyncCode = 'STALE' | 'NOT_MEMBER' | 'STATE' | 'OFFLINE' | 'INVALID'
export class SyncError extends Error { constructor(readonly code: SyncCode) { super(code); this.name = 'SyncError' } }
export type SyncRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>
/** The local vault as the engine sees it; both calls run in the vault's queue under the trusted person context. */
export interface SyncVault {
  syncExport(): Promise<(SyncValue & { id: string })[]>
  syncApply(changes: { id: string; value?: SyncValue }[]): Promise<void>
  /** Where its files are gone: a new, empty one. */
  startEmpty(): Promise<void>
}
/** Between two tries to bring passwords back that are gone from this computer. */
const BRING_BACK_MS = 15_000
interface SyncDevice { deviceId: string; label: string; platform: string; current: boolean }
/** new: nobody opened it yet · elsewhere: opened on another device (or before this app restarted) · waiting: our nonce is
 * posted, the device has not revealed yet · compare: both screens show `code` · mismatch: the device broke its commitment. */
interface SyncRequest extends SyncDevice { stage: 'new' | 'elsewhere' | 'waiting' | 'compare' | 'mismatch'; code?: string }
export type SyncView =
  | { state: 'off' }
  /** recovery: a recovery code exists, so this device can join with it instead of another device's approval. */
  | { state: 'joining'; code?: string; recovery?: boolean }
  | { state: 'blocked'; recovery?: boolean }
  /** A device that has the passwords answered 「不是我」 for this device's key; it asks again only when the person says so. */
  | { state: 'refused'; recovery?: boolean }
  /** recovery: set · unset · ask (unset, and this device has not offered it yet) */
  | { state: 'ready'; devices: SyncDevice[]; requests: SyncRequest[]; recovery: 'set' | 'unset' | 'ask' }

const b64 = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)
/** nonce / pinned / pinnedKey: this device's join round (its nonce, and the approver's nonce and key the code covers).
 * trusted: the newest membership entry this device verified; kept only while it is a member. pending: an entry it is
 * writing while not a member yet (creating the vault, recovering), from which it may start trusting; beside `trusted`, one
 * for a new vault in place of one the cloud says is gone, until the cloud took it (`settle`). */
const fileSchema = z.strictObject({ schema: z.literal(2), deviceId: z.string().min(1), publicKey: b64, secret: z.string(),
  nonce: b64.optional(), pinned: b64.optional(), pinnedKey: b64.optional(), trusted: z.string().optional(), pending: z.string().optional(),
  revision: z.string().regex(/^\d+$/), versions: z.record(z.string(), z.string().regex(/^\d+$/)), merged: z.boolean(),
  recoveryAsked: z.boolean().optional() })
type DeviceFile = z.infer<typeof fileSchema>
const remoteDevice = z.object({ deviceId: z.string(), label: z.string().nullable(), platform: z.string().nullable(), hostKind: z.string().nullable(),
  status: z.enum(['pending', 'approved', 'refused']), scope: z.enum(['full', 'granted']).nullable(), publicKey: b64, commitment: z.string().nullable(),
  approverDeviceId: z.string().nullable(), approverNonce: b64.nullable(), deviceNonce: b64.nullable() })
const remoteItem = z.object({ itemId: z.string(), version: z.string(), epoch: z.number(), wrappedKey: z.string().nullable(),
  ciphertext: z.string().nullable(), deleted: z.boolean(), revision: z.string() })
const remoteState = z.union([z.object({ initialized: z.literal(false) }), z.object({ initialized: z.literal(true), epoch: z.number().int(),
  revision: z.string(), rotationRequired: z.boolean(), recovery: z.boolean(), recoveryPublicKey: b64.nullable(), devices: z.array(remoteDevice),
  log: z.array(z.object({ seq: z.number().int(), body: z.string(), signature: z.string(), attestation: z.string().nullable() })),
  shares: z.array(z.object({ itemId: z.string().nullable(), epoch: z.number(), sealed: z.string() })), items: z.array(remoteItem) })])
type RemoteState = Extract<z.infer<typeof remoteState>, { initialized: true }>
type RemoteItem = z.infer<typeof remoteItem>
// Keys added later default here, so an entry written before they existed compares equal to its re-saved self.
const valueSchema = z.strictObject({ origin: z.string(), name: z.string().default(''), account: z.string(), accountSecret: z.boolean().default(false), password: z.string(),
  fields: z.array(z.strictObject({ id: z.string(), name: z.string(), value: z.string(), secret: z.boolean().default(true) })),
  grants: z.array(z.strictObject({ subject: z.string(), level: z.enum(['read', 'write']) })), sites: z.array(z.string()).default([]) })
const sameValue = (a: SyncValue, b: SyncValue) => JSON.stringify(valueSchema.parse(a)) === JSON.stringify(valueSchema.parse(b))

/** Sync state lives beside the account's vault root, never inside it: the vault requires its root to be empty
 * before it is first created, and treats anything else there as damage. */
export const syncRootDirectory = (vaultDirectory: string) => join(vaultDirectory, 'sync')
export const syncDirectory = (vaultDirectory: string, ownerId: string) => join(syncRootDirectory(vaultDirectory), ownerId)
export interface VaultSyncOptions {
  root: string; ownerId: string; deviceId: string; keys: VaultKeyProtector; rpc: SyncRpc; vault: SyncVault
  /** The person approved a device; scope by the device kind (pending owner decision 2: every device gets the whole vault). */
  scopeFor?(device: { hostKind: string | null; platform: string | null }): 'full' | 'granted'
  changed(): void
}
export class VaultSync {
  readonly #o: VaultSyncOptions
  #file?: DeviceFile
  #secret?: Buffer
  #vaultKey?: { epoch: number; key: Buffer }
  #state?: RemoteState
  #view: SyncView = { state: 'off' }
  #queue: Promise<unknown> = Promise.resolve()
  #writes: Promise<unknown> = Promise.resolve()
  /** The vault.json that is open, by the digest of its ciphertext; none until this start opened it. */
  #vault?: string
  /** One that was opened and not yet held against the vault.json the sync state was kept for (`check`). */
  #unchecked?: string
  /** The one the sync state is for (`synced-vault`), read once: what is on the disk later may be a copy put back. */
  #synced?: string
  /** The password files are gone from this computer (`DATA_MISSING`), as the last pull found. */
  #missing = false
  /** The cloud's last answer: nobody's passwords are there. */
  #nothing = false
  /** The last pull did not get as far as the cloud. */
  #unreached = false
  #closed = false
  #closing?: Promise<void>
  #later?: ReturnType<typeof setTimeout>
  readonly #active = new Set<Promise<unknown>>()
  /** Per requesting device: the nonce this device posted as approver, and the key and commitment it saw before posting.
   * Lost on restart: the request then shows as elsewhere, and opening it again starts a new round. */
  readonly #challenges = new Map<string, { nonce: string; publicKey: string; commitment: string }>()
  constructor(options: VaultSyncOptions) { this.#o = options }
  view(): SyncView { return this.#view }
  sealAdmission(): void { this.#closed = true; clearTimeout(this.#later) }
  dispose() { this.sealAdmission(); this.#secret?.fill(0); this.#secret = undefined; this.#vaultKey?.key.fill(0); this.#vaultKey = undefined; this.#file = undefined; this.#challenges.clear(); this.#view = { state: 'off' } }

  /** Seal admission before waiting for independent publish operations,
   * serialized UI work and atomic device-file writes. Erasure waits for this. */
  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.sealAdmission()
    return this.#closing = (async () => {
      for (;;) {
        const queue = this.#queue, writes = this.#writes
        await Promise.allSettled([...this.#active, queue, writes])
        if (!this.#active.size && this.#queue === queue && this.#writes === writes) break
      }
      this.dispose()
    })()
  }
  private assertOpen() { if (this.#closed) throw new VaultError('UNAVAILABLE') }
  private track<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new VaultError('UNAVAILABLE'))
    const pending = Promise.resolve().then(() => { this.assertOpen(); return work() })
    this.#active.add(pending)
    const settled = () => { this.#active.delete(pending) }
    void pending.then(settled, settled)
    return pending
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    return this.track(() => {
      const next = this.#queue.then(() => { this.assertOpen(); return work() })
      this.#queue = next.catch(() => undefined)
      return next
    })
  }
  private async call<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    this.assertOpen()
    let result: T
    try { result = await this.#o.rpc(name, args) as T }
    catch (error) { throw toSyncError(error) }
    this.assertOpen()
    return result
  }
  private get path() { return join(this.#o.root, 'sync-device.json') }
  private binding(deviceId: string) { return JSON.stringify(['gugu-vault-sync-device', 1, this.#o.ownerId, deviceId]) }
  /** What this device wrote down about the sync, as it is on disk: read without its key. */
  private async record(): Promise<DeviceFile | undefined> {
    let raw: string | undefined
    try { raw = await readFile(this.path, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new VaultError('STORAGE_FAILED') }
    const parsed = raw ? fileSchema.safeParse(JSON.parse(raw)) : undefined
    return parsed?.success && parsed.data.deviceId === this.#o.deviceId ? parsed.data : undefined
  }
  private async load(): Promise<DeviceFile> {
    if (this.#file) return this.#file
    const file = await this.record()
    if (file) {
      // ❌ kept before its key opened: a key store that failed once would leave this run without the key.
      this.#secret = await this.#o.keys.unwrap(file.secret, this.binding(file.deviceId))
      return this.#file = file
    }
    // No key yet (or one from another device id): a fresh key pair, and the device asks to join again.
    const pair = await c.createDeviceKeyPair()
    try {
      this.#file = { schema: 2, deviceId: this.#o.deviceId, publicKey: pair.publicKey, secret: await this.#o.keys.wrap(pair.secretKey, this.binding(this.#o.deviceId)),
        revision: '0', versions: {}, merged: false }
      this.#secret = Buffer.from(pair.secretKey)
      await this.save()
      return this.#file
    } finally { pair.secretKey.fill(0) }
  }
  private save(): Promise<void> { return this.write(this.path, () => this.#file && JSON.stringify(this.#file)) }
  private write(path: string, content: () => string | undefined): Promise<void> {
    this.assertOpen()
    const write = this.#writes.then(async () => {
      this.assertOpen()
      const text = content()
      if (text === undefined) return
      await mkdir(this.#o.root, { recursive: true, mode: 0o700 })
      const temporary = `${path}.${randomUUID()}.tmp`
      await writeFile(temporary, text, { mode: 0o600 })
      await rename(temporary, path)
    })
    this.#writes = write.catch(() => undefined)
    return write
  }
  private pair(file: DeviceFile): c.DeviceKeyPair {
    if (!this.#secret) throw new VaultError('LOCKED')
    return { publicKey: file.publicKey, secretKey: this.#secret }
  }
  private signer(file: DeviceFile) { return { id: file.deviceId, pair: this.pair(file) } }
  private trusted(file: DeviceFile): MemberSnapshot | undefined { return file.trusted ? parseSnapshot(file.trusted) : undefined }
  private member(file: DeviceFile): MemberSnapshot {
    const trusted = this.trusted(file)
    if (!trusted) throw new SyncError('NOT_MEMBER')
    return trusted
  }
  private async openVaultKey(state: RemoteState, file: DeviceFile): Promise<Buffer | undefined> {
    if (this.#vaultKey?.epoch === state.epoch) return this.#vaultKey.key
    const share = state.shares.find(entry => entry.itemId === null && entry.epoch === state.epoch)
    if (!share) return undefined
    const key = await c.openVaultKey(this.pair(file), state.epoch, share.sealed)
    // Only the key the devices signed for: one the cloud made up would hand it everything written with it.
    if (c.keyHash(this.#o.ownerId, state.epoch, key) !== this.trusted(file)?.keyHash) { key.fill(0); throw new SyncError('INVALID') }
    this.#vaultKey?.key.fill(0); this.#vaultKey = { epoch: state.epoch, key }
    return key
  }
  private seal(vaultKey: Buffer, epoch: number, id: string, version: number, value: SyncValue, itemKey = c.randomKey()) {
    try {
      return { wrappedKey: c.boxed(vaultKey, itemKey, c.aad('item-key', this.#o.ownerId, id, epoch)),
        ciphertext: c.boxed(itemKey, Buffer.from(JSON.stringify(value), 'utf8'), c.aad('item', this.#o.ownerId, id, version)) }
    } finally { itemKey.fill(0) }
  }
  private open(vaultKey: Buffer, item: RemoteItem): SyncValue {
    const itemKey = c.unboxed(vaultKey, item.wrappedKey!, c.aad('item-key', this.#o.ownerId, item.itemId, item.epoch))
    try {
      const bytes = c.unboxed(itemKey, item.ciphertext!, c.aad('item', this.#o.ownerId, item.itemId, Number(item.version)))
      try {
        const parsed = valueSchema.safeParse(JSON.parse(bytes.toString('utf8')))
        if (!parsed.success) throw new VaultError('DATA_DAMAGED')
        return parsed.data
      } finally { bytes.fill(0) }
    } finally { itemKey.fill(0) }
  }

  /** Pull, join, merge and apply. Safe to call often; serialized. */
  refresh(): Promise<SyncView> {
    return this.serial(async () => {
      try { this.#view = await this.step(); this.#unreached = false }
      catch (error) {
        this.#unreached = error instanceof SyncError && error.code === 'OFFLINE'
        if (!this.#unreached) this.#view = { state: 'off' }
        // ❌ left to the next change hint: the person has no passwords until then, and the connection may never have dropped.
        else if (this.#missing || (this.#file?.trusted && !this.#file.merged)) this.later(BRING_BACK_MS)
        throw error
      } finally { this.#o.changed() }
      return this.#view
    })
  }
  /** Asked when the password files are gone from this computer: what of the cloud's copy? Waits for the first pull since they
   * are, which brings them back when it can. `none`: this device never joined, was removed, or the last answer was that nothing
   * is there (its membership stays: that answer can be wrong, and the next one brings them back) · `unreached`:
   * they come back once it is · `unopened`: it answered, and they could not be opened (an answer this version does not know,
   * no key yet). That may pass, so the person can only wait: ❌ this device's key or its membership given up for it.
   * Fails where the system's key store does not open this device's key: the cloud cannot be asked. */
  async cloudCopy(): Promise<'none' | 'unreached' | 'unopened'> {
    // Looked at first: one that never joined has nothing to wait for, whatever the key store does.
    if (!(this.#file ?? await this.track(() => this.record()))?.trusted) return 'none'
    await this.track(() => this.load()).catch(error => { throw error instanceof VaultError && error.code === 'CANNOT_UNLOCK' ? new VaultError('SYSTEM_STORAGE_UNAVAILABLE') : error })
    await this.#queue
    if (!this.#missing) await this.refresh().catch(() => undefined)
    return !this.#file?.trusted ? 'none' : this.#unreached ? 'unreached' : this.#nothing ? 'none' : 'unopened'
  }
  private async fetch(file: DeviceFile, since: string, logSince = file.pending ? 0 : this.trusted(file)?.seq ?? 0) {
    const answer = await this.call('password_vault_state', { p_device_id: file.deviceId, p_since: Number(since), p_log_since: logSince })
    this.#nothing = false
    const parsed = remoteState.safeParse(answer)
    if (!parsed.success) throw new SyncError('INVALID')
    if (parsed.data.initialized) { await this.settle(file, parsed.data); await this.verify(file, parsed.data) }
    // ❌ this device's membership given up for it: the answer can be wrong, and without it the log could not be read again.
    else { this.#nothing = true; this.#state = undefined }
    return parsed.data
  }
  /** This member asked for a new vault (`initializeVault`) and no answer came: it was made if the log holds the entry this
   * device wrote for it. */
  private async settle(file: DeviceFile, state: RemoteState) {
    if (!file.trusted || !file.pending) return
    if (state.log.some(entry => entry.body === file.pending)) await this.leave(file)
    else { delete file.pending; await this.save() }
  }
  /** What this device was a member of is gone, and its key with it. */
  private async leave(file: DeviceFile) {
    delete file.trusted; this.#vaultKey?.key.fill(0); this.#vaultKey = undefined
    await this.startOver(file)
  }
  /** While this device is a member, the cloud's word on who holds the key and which key is current counts only as far
   * as the signed log agrees. Not a member (any more): nothing to trust; it starts again from the entry that admits it. */
  private async verify(file: DeviceFile, state: RemoteState) {
    const me = state.devices.find(device => device.deviceId === file.deviceId)
    if (me?.status !== 'approved' || me.publicKey !== file.publicKey) {
      if (file.trusted) { delete file.trusted; await this.save() }
      return
    }
    const trusted = this.trusted(file)
    const head = await verifyLog(this.#o.ownerId, trusted ? state.log.filter(entry => entry.seq > trusted.seq) : state.log,
      trusted ? { trusted } : { pending: file.pending, approverKey: file.pinnedKey, self: { id: file.deviceId, key: file.publicKey } })
    if (!head || head.epoch !== state.epoch || (head.recovery !== null) !== state.recovery
      || !head.members.some(member => member.id === file.deviceId && member.key === file.publicKey)) throw new SyncError('INVALID')
    const text = snapshotText(head)
    if (file.trusted === text) return
    file.trusted = text
    delete file.pending; delete file.nonce; delete file.pinned; delete file.pinnedKey
    await this.save()
  }
  private async initializeVault(file: DeviceFile) {
    // No passwords anywhere yet: nothing to sync and nobody to ask. The device with the first entry creates the vault;
    // the second of two racing first devices then asks to join.
    if (!(await this.#o.vault.syncExport()).length) return null
    const vaultKey = c.randomKey()
    try {
      const { entry } = await writeEntry(this.#o.ownerId, undefined, { epoch: 1, keyHash: c.keyHash(this.#o.ownerId, 1, vaultKey), recovery: null,
        members: [{ id: file.deviceId, key: file.publicKey, scope: 'full' }] }, this.signer(file))
      file.pending = entry.body; await this.save()
      await this.call('password_vault_initialize', { p_device_id: file.deviceId, p_public_key: file.publicKey,
        p_sealed_key: await c.sealVaultKey(file.publicKey, 1, vaultKey), p_entry: entry })
      // Only now that the cloud took a new one is the old one known to be gone.
      await this.leave(file)
    } catch (error) {
      if (!(error instanceof SyncError) || error.code !== 'STATE') throw error
      delete file.pending; await this.save()
    } finally { vaultKey.fill(0) }
    return this.fetch(file, '0')
  }
  /** The next pull starts from nothing again, and what is here merges into it. */
  private async startOver(file: DeviceFile): Promise<void> {
    Object.assign(file, { merged: false, revision: '0', versions: {} }); this.#state = undefined; this.#synced = ''; await this.save()
  }
  // @@@synced-vault - `versions` and `revision` say what the cloud and one vault.json have in common, so they count only
  // for that one. This file beside them names it, and only once everything is merged. Another vault.json may be opened (an
  // older copy put back, a new vault, one an older Gugu wrote, a write that stopped half way): its values can be older than
  // the versions say, and an edit of one would go over the newer value in the cloud. So all is pulled and merged again first.
  private get syncedPath() { return join(this.#o.root, 'synced-vault') }
  private mark(vault: string): Promise<void> { this.#vault = this.#synced = vault; return this.write(this.syncedPath, () => vault) }
  /** Called by the vault, inside its queue, when it opened this vault.json, or stays on it after a change that reached only
   * the cloud. It opens either way: a check that failed is
   * made again before anything is written to the cloud. */
  async opened(vault: string): Promise<void> {
    if (vault === this.#vault) return
    this.#vault = this.#unchecked = vault
    await this.track(async () => { const file = await this.load(); await this.check(file); if (file.trusted && !file.merged) this.later() }).catch(() => undefined)
  }
  /** Called by the vault when this vault.json took the place of the one that was open. Not noted: merged again next time. */
  async wrote(vault: string): Promise<void> {
    this.#vault = vault
    if (this.#unchecked === undefined && this.#file?.merged) await this.track(() => this.mark(vault)).catch(() => undefined)
  }
  private async check(file: DeviceFile): Promise<void> {
    const vault = this.#unchecked
    if (vault === undefined) return
    if ((this.#synced ??= await readFile(this.syncedPath, 'utf8').catch(() => '')) !== vault) await this.startOver(file)
    if (this.#unchecked === vault) this.#unchecked = undefined
  }
  private later(delay = 0): void { clearTimeout(this.#later); this.#later = setTimeout(() => { void this.refresh().catch(() => {}) }, delay); this.#later.unref?.() }
  private async step(): Promise<SyncView> {
    const file = await this.load()
    // Opens the vault. One that cannot be opened now says so where it is used, and is looked at next time.
    this.#missing = !!file.trusted && await this.#o.vault.syncExport().then(() => false, error => error instanceof VaultError && error.code === 'DATA_MISSING')
    await this.check(file)
    const since = file.revision, current = await this.fetch(file, since)
    let state = current.initialized ? current : await this.initializeVault(file)
    if (!state) return { state: 'off' }
    if (!state.initialized) throw new SyncError('STATE')
    const me = state.devices.find(device => device.deviceId === file.deviceId)
    if (me?.status !== 'approved' || me.publicKey !== file.publicKey) {
      // Removed elsewhere, never joined, or approved under a key this device no longer has (reinstalled): edits stay
      // local and merge when this device joins again; a lost key simply asks again.
      if (file.merged) await this.startOver(file)
      if (me?.status === 'refused' && me.publicKey === file.publicKey) return { state: 'refused', recovery: state.recovery }
      return { ...await this.join(file, state, me?.status === 'pending' ? me : undefined), recovery: state.recovery }
    }
    const vaultKey = await this.openVaultKey(state, file)
    if (!vaultKey) return { state: 'joining' }
    if (this.#missing) { await this.makeRoom(file, vaultKey); return this.step() }
    // A brand-new member pulls everything once, then only what changed.
    if (!file.merged && since !== '0') { Object.assign(file, { revision: '0', versions: {} }); state = await this.fetch(file, '0') as RemoteState }
    this.#state = state
    await this.apply(file, state, vaultKey)
    if (!file.merged) await this.merge(file, state, vaultKey)
    // Another vault.json was opened meanwhile.
    if (this.#state !== state) return this.step()
    if (state.rotationRequired && me.scope === 'full') { await this.rotate([]); this.#state = state = await this.fetch(file, file.revision) as RemoteState }
    return this.ready(file, state)
  }
  /** The password files are gone here. All of it is in the cloud, and opens: an empty vault, for the pull from the start that
   * every new one gets. */
  private async makeRoom(file: DeviceFile, vaultKey: Buffer): Promise<void> {
    const all = await this.fetch(file, '0') as RemoteState
    for (const item of all.items) if (!item.deleted) this.open(vaultKey, item)
    await this.#o.vault.startEmpty()
  }
  private async requestJoin(file: DeviceFile): Promise<Extract<SyncView, { state: 'joining' | 'blocked' }>> {
    file.nonce = c.randomNonce(); delete file.pinned; delete file.pinnedKey; await this.save()
    try { await this.call('password_vault_request', { p_device_id: file.deviceId, p_public_key: file.publicKey, p_commitment: c.commitment(file.publicKey, file.nonce) }) }
    catch (error) { if (error instanceof SyncError && error.code === 'STATE') return { state: 'blocked' }; throw error }
    return { state: 'joining' }
  }
  private async join(file: DeviceFile, state: RemoteState, me: z.infer<typeof remoteDevice> | undefined): Promise<Extract<SyncView, { state: 'joining' | 'blocked' }>> {
    if (!me || me.publicKey !== file.publicKey) return this.requestJoin(file)
    if (!file.nonce) {
      // The nonce behind this request is gone (reinstalled store): ask again with a new one.
      await this.call('password_vault_dismiss', { p_caller_device_id: file.deviceId, p_device_id: file.deviceId })
      return this.requestJoin(file)
    }
    if (!me.approverNonce && !me.deviceNonce && !file.pinned) return { state: 'joining' }
    // Pin the approver's nonce and key before revealing ours. The code and signed membership must use that pair;
    // a changed round starts with a fresh nonce so the cloud cannot choose a new approver after the reveal.
    if (!file.pinned && !me.deviceNonce && me.approverNonce) {
      const approver = state.devices.find(device => device.deviceId === me.approverDeviceId && device.status === 'approved')
      if (!approver) return { state: 'joining' }
      file.pinned = me.approverNonce; file.pinnedKey = approver.publicKey; await this.save()
    }
    if (!file.pinned || !file.pinnedKey || me.approverNonce !== file.pinned || me.deviceNonce && me.deviceNonce !== file.nonce) return this.requestJoin(file)
    if (!me.deviceNonce) await this.call('password_vault_reveal', { p_device_id: file.deviceId, p_device_nonce: file.nonce })
    return { state: 'joining', code: c.shortCode(file.publicKey, file.nonce, file.pinned, file.pinnedKey) }
  }
  private async apply(file: DeviceFile, state: RemoteState, vaultKey: Buffer) {
    const changes: { id: string; value?: SyncValue }[] = []
    for (const item of state.items) {
      if (file.versions[item.itemId] === item.version) continue
      changes.push(item.deleted ? { id: item.itemId } : { id: item.itemId, value: this.open(vaultKey, item) })
    }
    await this.#o.vault.syncApply(changes)
    if (this.#state !== state) return
    for (const item of state.items) file.versions[item.itemId] = item.version
    file.revision = maxRevision(file.revision, state.revision)
    await this.save()
  }
  /** First sync of a device that already had a local vault. What both have saved for one website and account becomes one entry
   * where it is the same (`joined`); else both stay, and the one from here says so in its name if they are called alike. */
  private async merge(file: DeviceFile, state: RemoteState, vaultKey: Buffer) {
    const cloud = state.items.filter(item => !item.deleted).map(item => ({ id: item.itemId, value: this.open(vaultKey, item) }))
    const local = await this.#o.vault.syncExport(), sent: SyncValue[] = [], changes = new Map<string, SyncValue | undefined>()
    if (this.#state !== state) return
    for (const { id, ...value } of local) {
      if (file.versions[id]) continue
      const there = cloud.filter(item => sameLogin(item.value, value)), twin = there.find(item => joined(item.value, value))
      if (twin) {
        const both = joined(twin.value, value)!
        if (!sameValue(both, twin.value)) { await this.publishSave(file, state.epoch, vaultKey, twin.id, both); twin.value = both; changes.set(twin.id, both) }
        changes.set(id, undefined)
        continue
      }
      const named = there.some(item => shownName(item.value) === shownName(value)) ? { ...value, name: this.fromHere(file, state, value, [...there.map(item => item.value), ...sent]) } : value
      await this.publishSave(file, state.epoch, vaultKey, id, named); sent.push(named)
      if (named !== value) changes.set(id, named)
    }
    // Only now: cut off before, the next merge pulls what the cloud took. ❌ left out: the next edit here would take the name back.
    await this.#o.vault.syncApply([...changes].map(([id, value]) => value ? { id, value } : { id }))
    if (this.#state !== state || this.#unchecked !== undefined) return
    file.merged = true; await this.save()
    if (this.#vault !== undefined) await this.mark(this.#vault)
  }
  /** In the language Gugu has here now; it stays so on every computer. */
  private fromHere(file: DeviceFile, state: RemoteState, value: SyncValue, others: SyncValue[]): string {
    const computer = state.devices.find(device => device.deviceId === file.deviceId)?.label || computerName()
    const { fromComputer, fromComputerAgain } = hostCopy().passwordVault
    return nameFrom(shownName(value), computer, (name, count) => hostText(count > 1 ? fromComputerAgain : fromComputer, { computer: name, count: String(count) }), new Set(others.filter(other => sameLogin(other, value)).map(shownName)))
  }
  private ready(file: DeviceFile, state: RemoteState): SyncView {
    const view = (device: z.infer<typeof remoteDevice>): SyncDevice => ({ deviceId: device.deviceId, label: device.label ?? '', platform: device.platform ?? '', current: device.deviceId === file.deviceId })
    const requests = state.devices.filter(device => device.status === 'pending').map((device): SyncRequest => {
      const mine = this.#challenges.get(device.deviceId)
      if (!device.approverNonce) return { ...view(device), stage: 'new' }
      // Opened by this device before a restart (its nonce is gone): still ours to open again, not another device's.
      if (!mine || device.approverNonce !== mine.nonce) return { ...view(device), stage: device.approverDeviceId === file.deviceId ? 'new' : 'elsewhere' }
      if (!this.kept(device, mine)) return { ...view(device), stage: 'mismatch' }
      if (!device.deviceNonce) return { ...view(device), stage: 'waiting' }
      return { ...view(device), stage: 'compare', code: c.shortCode(device.publicKey, device.deviceNonce, mine.nonce, file.publicKey) }
    })
    const recovery = state.recovery ? 'set' : file.recoveryAsked ? 'unset' : 'ask'
    const members = this.trusted(file)?.members ?? []
    const signed = (device: z.infer<typeof remoteDevice>) => members.some(member => member.id === device.deviceId && member.key === device.publicKey)
    return { state: 'ready', devices: state.devices.filter(device => device.status === 'approved' && signed(device)).map(view), requests, recovery }
  }

  /** The requesting device committed to its key and nonce before seeing ours: the key and commitment we saw before posting
   * our nonce must still be the ones shown, and its nonce, once revealed, must open that commitment. */
  private kept(device: z.infer<typeof remoteDevice>, mine: { publicKey: string; commitment: string }) {
    return device.publicKey === mine.publicKey && device.commitment === mine.commitment
      && (!device.deviceNonce || c.verifyCommitment(device.publicKey, device.deviceNonce, mine.commitment))
  }
  /** The person is at this device while a request waits: post our nonce so both screens show the code. A request opened
   * elsewhere (another device, or this one before a restart) is dropped instead; the device asks again at once with a
   * fresh nonce, and the next open here takes it. */
  challenge(deviceId: string): Promise<SyncView> {
    return this.serial(async () => {
      const file = await this.load(), state = await this.fetch(file, file.revision)
      const device = state.initialized ? state.devices.find(entry => entry.deviceId === deviceId && entry.status === 'pending') : undefined
      if (!device?.commitment) throw new SyncError('STATE')
      if (this.#challenges.get(deviceId)?.nonce === device.approverNonce) return
      if (device.approverNonce) {
        this.#challenges.delete(deviceId)
        await this.call('password_vault_dismiss', { p_caller_device_id: file.deviceId, p_device_id: deviceId })
        return
      }
      const nonce = c.randomNonce()
      await this.call('password_vault_challenge', { p_approver_device_id: file.deviceId, p_device_id: deviceId, p_approver_nonce: nonce })
      this.#challenges.set(deviceId, { nonce, publicKey: device.publicKey, commitment: device.commitment })
    }).then(() => this.refresh())
  }
  /** The codes matched on both screens: seal the vault key to exactly the key whose code was shown. */
  approve(deviceId: string): Promise<SyncView> {
    return this.serial(async () => {
      const file = await this.load(), state = await this.fetch(file, file.revision)
      if (!state.initialized) throw new SyncError('STATE')
      const device = state.devices.find(entry => entry.deviceId === deviceId && entry.status === 'pending'), mine = this.#challenges.get(deviceId)
      if (!device || !mine || device.approverNonce !== mine.nonce || !device.deviceNonce || !this.kept(device, mine)) throw new SyncError('STATE')
      const vaultKey = await this.openVaultKey(state, file)
      if (!vaultKey) throw new SyncError('NOT_MEMBER')
      const trusted = this.member(file), scope = this.#o.scopeFor?.(device) ?? 'full'
      const shares = scope === 'full' ? [{ deviceId, sealed: await c.sealVaultKey(device.publicKey, state.epoch, vaultKey) }] : []
      const { entry } = await writeEntry(this.#o.ownerId, trusted, { epoch: trusted.epoch, keyHash: trusted.keyHash, recovery: trusted.recovery,
        members: [...trusted.members.filter(member => member.id !== deviceId), { id: deviceId, key: device.publicKey, scope }] }, this.signer(file))
      await this.call('password_vault_approve', { p_approver_device_id: file.deviceId, p_device_id: deviceId, p_public_key: device.publicKey,
        p_scope: scope, p_epoch: state.epoch, p_shares: shares, p_entry: entry })
      this.#challenges.delete(deviceId)
    }).then(() => this.refresh())
  }
  /** 「不是我」: the request stays refused for its key, so it does not come back by itself. */
  reject(deviceId: string): Promise<SyncView> {
    return this.serial(async () => {
      const file = await this.load()
      await this.call('password_vault_refuse', { p_caller_device_id: file.deviceId, p_device_id: deviceId })
      this.#challenges.delete(deviceId)
    }).then(() => this.refresh())
  }
  /** Refused, and the person asks again on purpose: a new device key makes a new request. */
  askAgain(): Promise<SyncView> {
    return this.serial(async () => {
      const file = await this.load(), pair = await c.createDeviceKeyPair()
      try {
        Object.assign(file, { publicKey: pair.publicKey, secret: await this.#o.keys.wrap(pair.secretKey, this.binding(file.deviceId)), merged: false, revision: '0', versions: {} })
        delete file.nonce; delete file.pinned; delete file.pinnedKey; delete file.trusted; delete file.pending
        this.#secret?.fill(0); this.#secret = Buffer.from(pair.secretKey)
        await this.save()
      } finally { pair.secretKey.fill(0) }
    }).then(() => this.refresh())
  }
  /** Remove a device and re-key, so it cannot read anything written afterwards. */
  remove(deviceId: string): Promise<SyncView> {
    return this.serial(() => this.rotate([deviceId])).then(() => this.refresh())
  }
  /** Generate the recovery code (or replace it: the old one stops opening anything). Returns the code, shown once. */
  createRecovery(): Promise<{ view: SyncView; code: string }> {
    let code = ''
    return this.serial(async () => {
      const file = await this.load(), state = await this.fetch(file, file.revision)
      if (!state.initialized) throw new SyncError('STATE')
      const vaultKey = await this.openVaultKey(state, file)
      if (!vaultKey) throw new SyncError('NOT_MEMBER')
      const trusted = this.member(file), next = c.recoveryCode(), keys = await c.recoveryKeys(next)
      try {
        if (trusted.recovery) await this.rotate([], { pair: keys.pair, verifier: keys.verifier })
        else {
          const { entry } = await writeEntry(this.#o.ownerId, trusted, { epoch: trusted.epoch, keyHash: trusted.keyHash, members: trusted.members,
            recovery: keys.pair.publicKey }, this.signer(file), keys.pair)
          await this.call('password_vault_set_recovery', { p_device_id: file.deviceId, p_epoch: state.epoch, p_public_key: keys.pair.publicKey,
            p_verifier: keys.verifier, p_sealed: await c.sealVaultKey(keys.pair.publicKey, state.epoch, vaultKey), p_entry: entry })
        }
      } finally { keys.pair.secretKey.fill(0) }
      file.recoveryAsked = true; await this.save()
      code = next
    }).then(async () => ({ view: await this.refresh(), code }))
  }
  /** Drop the recovery code; re-keying makes sure it opens nothing written before or after. */
  removeRecovery(): Promise<SyncView> {
    return this.serial(() => this.rotate([], 'drop')).then(() => this.refresh())
  }
  /** The person chose not to set a code now; it stays available under the device list. */
  skipRecovery(): Promise<SyncView> {
    return this.serial(async () => { const file = await this.load(); file.recoveryAsked = true; await this.save() }).then(() => this.refresh())
  }
  /** Every other device is gone: join with the account and the code. The code is used up, and a new one is issued. */
  recover(code: string): Promise<{ view: SyncView; code: string }> {
    return this.serial(async () => {
      const file = await this.load()
      let keys: Awaited<ReturnType<typeof c.recoveryKeys>>
      try { keys = await c.recoveryKeys(code) } catch { throw new SyncError('INVALID') }
      try {
        const begun = await this.call<{ epoch: number; sealed: string }>('password_vault_recovery_begin', { p_device_id: file.deviceId, p_proof: keys.proof })
        const vaultKey = await c.openVaultKey(keys.pair, begun.epoch, begun.sealed)
        try {
          // Who holds the key, as the devices signed it: from the entry the code vouched for when it was made, to now.
          // The key the cloud handed over must be the one they signed for.
          const state = await this.fetch(file, file.revision, 0)
          const head = state.initialized ? await verifyLog(this.#o.ownerId, state.log, { recoveryKey: keys.pair.publicKey }) : undefined
          if (!head || head.recovery !== keys.pair.publicKey || head.epoch !== begun.epoch || head.keyHash !== c.keyHash(this.#o.ownerId, begun.epoch, vaultKey)) throw new SyncError('INVALID')
          const { entry } = await writeEntry(this.#o.ownerId, head, { epoch: head.epoch, keyHash: head.keyHash, recovery: null,
            members: [...head.members.filter(member => member.id !== file.deviceId), { id: file.deviceId, key: file.publicKey, scope: 'full' }] },
          { id: RECOVERY_SIGNER, pair: keys.pair })
          file.pending = entry.body; await this.save()
          await this.call('password_vault_recover', { p_device_id: file.deviceId, p_proof: keys.proof, p_public_key: file.publicKey, p_epoch: begun.epoch,
            p_sealed_key: await c.sealVaultKey(file.publicKey, begun.epoch, vaultKey), p_entry: entry })
        } catch (error) { vaultKey.fill(0); throw error }
        this.#vaultKey?.key.fill(0); this.#vaultKey = { epoch: begun.epoch, key: vaultKey }
        // Pull everything and merge this device's own entries, as for any device that joins.
        Object.assign(file, { merged: false, revision: '0', versions: {}, recoveryAsked: true }); delete file.nonce; delete file.pinned; delete file.pinnedKey; await this.save()
      } finally { keys.pair.secretKey.fill(0) }
    }).then(() => this.createRecovery())
  }
  private async rotate(remove: string[], recovery: 'keep' | 'drop' | { pair: c.DeviceKeyPair; verifier: string } = 'keep') {
    const file = await this.load(), state = await this.fetch(file, '0')
    if (!state.initialized) throw new SyncError('STATE')
    const oldKey = await this.openVaultKey(state, file)
    if (!oldKey) throw new SyncError('NOT_MEMBER')
    const trusted = this.member(file), epoch = state.epoch + 1, nextKey = c.randomKey()
    try {
      const items = state.items.filter(item => !item.deleted).map(item => {
        const value = this.open(oldKey, item), version = Number(item.version) + 1
        return { itemId: item.itemId, expectedVersion: Number(item.version), ...this.seal(nextKey, epoch, item.itemId, version, value) }
      })
      // The new key goes only to devices the signed membership lists, and only while the cloud still lists them under
      // the same key: a device the cloud added on its own receives nothing.
      const keep: Member[] = trusted.members.filter(member => member.scope === 'full' && !remove.includes(member.id)
        && state.devices.some(device => device.deviceId === member.id && device.status === 'approved' && device.scope === 'full' && device.publicKey === member.key))
      const shares = await Promise.all(keep.map(async member => ({ deviceId: member.id, sealed: await c.sealVaultKey(member.key, epoch, nextKey) })))
      // The recovery code is one more holder of the key: re-sealed to the code the devices signed for, replaced by a new
      // one, or dropped.
      const recoveryKey = recovery === 'drop' ? null : recovery === 'keep' ? trusted.recovery : recovery.pair.publicKey
      const p_recovery = recovery === 'drop' || recoveryKey === null ? null : recovery === 'keep' ? { sealed: await c.sealVaultKey(recoveryKey, epoch, nextKey) }
        : { publicKey: recoveryKey, verifier: recovery.verifier, sealed: await c.sealVaultKey(recoveryKey, epoch, nextKey) }
      const { entry } = await writeEntry(this.#o.ownerId, trusted, { epoch, keyHash: c.keyHash(this.#o.ownerId, epoch, nextKey), members: keep, recovery: recoveryKey },
        this.signer(file), typeof recovery === 'object' ? recovery.pair : undefined)
      const result = await this.call<{ revision: string }>('password_vault_rotate', { p_device_id: file.deviceId, p_epoch: state.epoch, p_remove_device_ids: remove,
        p_items: items, p_shares: shares, p_recovery, p_entry: entry })
      this.#vaultKey?.key.fill(0); this.#vaultKey = { epoch, key: Buffer.from(nextKey) }
      // Re-keying changes no value: the local vault keeps these items as they are.
      for (const item of items) file.versions[item.itemId] = String(item.expectedVersion + 1)
      this.advance(file, result.revision); await this.save()
    } finally { nextKey.fill(0) }
  }

  /** Called by the vault before a local commit. A device that never joined keeps the change local; it merges on joining.
   * A joined device that cannot reach the cloud, or has not merged the vault.json it opened, refuses the edit: offline
   * devices read and use, they do not edit. */
  publish(change: SyncChange): Promise<void> { return this.track(() => this.publishNow(change)) }
  private async publishNow(change: SyncChange): Promise<void> {
    const file = await this.load()
    await this.check(file)
    if (!file.merged) {
      if (!file.trusted || this.#nothing) return
      this.later(); throw new VaultError('SYNCING')
    }
    const vault = this.#vault
    try {
      // Until the local write is done (`wrote`), the versions are ahead of vault.json.
      await this.mark('')
      const state = this.#state ?? await this.fetch(file, file.revision)
      // Not merged any more: the one there is a new one, which this device made.
      if (!state.initialized || !file.merged) throw new SyncError('NOT_MEMBER')
      const vaultKey = await this.openVaultKey(state, file)
      if (!vaultKey) throw new SyncError('NOT_MEMBER')
      if (change.kind === 'save') {
        try { await this.publishSave(file, state.epoch, vaultKey, change.id, change.value) }
        catch (error) { if (!(error instanceof SyncError && error.code === 'STALE' && await this.alreadyThere(file, vaultKey, change.id, change.value))) throw error }
      } else if (file.versions[change.id]) {
        const result = await this.call<{ revision: string }>('password_vault_delete', { p_device_id: file.deviceId, p_item_id: change.id, p_expected_version: Number(file.versions[change.id]) })
        file.versions[change.id] = String(Number(file.versions[change.id]) + 1); this.advance(file, result.revision); await this.save()
      }
    } catch (error) {
      // Another device changed it first (or the key moved on): the person sees a conflict, and the next refresh pulls it.
      this.later()
      // The call failed: no version went on, so if the cloud has the change after all, the next one of this item is stale.
      // Any other failure may have come after its yes, with the version already counted: what is open is behind it now.
      if (vault !== undefined) await (error instanceof SyncError ? this.mark(vault) : this.opened(vault))
      if (error instanceof SyncError && error.code === 'STALE') throw new VaultError('STALE_REFERENCE')
      throw new VaultError('UNAVAILABLE')
    }
  }
  /** A retry after the cloud write succeeded but the local commit did not: the cloud already holds exactly this value. */
  private async alreadyThere(file: DeviceFile, vaultKey: Buffer, id: string, value: SyncValue): Promise<boolean> {
    const state = await this.fetch(file, file.revision)
    const item = state.initialized ? state.items.find(entry => entry.itemId === id && !entry.deleted) : undefined
    if (!item || !sameValue(this.open(vaultKey, item), value)) return false
    file.versions[id] = item.version; await this.save()
    return true
  }
  private async publishSave(file: DeviceFile, epoch: number, vaultKey: Buffer, id: string, value: SyncValue) {
    const { versions } = file, expected = Number(versions[id] ?? 0), sealed = this.seal(vaultKey, epoch, id, expected + 1, value)
    const result = await this.call<{ version: string; revision: string }>('password_vault_save', { p_device_id: file.deviceId, p_item_id: id,
      p_expected_version: expected, p_epoch: epoch, p_wrapped_key: sealed.wrappedKey, p_ciphertext: sealed.ciphertext, p_shares: [] })
    versions[id] = result.version; this.advance(file, result.revision); await this.save()
  }
  /** Our own write may skip the revision only when nothing else was written in between. */
  private advance(file: DeviceFile, revision: string) {
    if (BigInt(revision) === BigInt(file.revision) + 1n) file.revision = revision
  }
}
const maxRevision = (a: string, b: string) => BigInt(a) > BigInt(b) ? a : b
function toSyncError(error: unknown): SyncError {
  const value = error as { code?: string; message?: string } | undefined
  if (value?.code === 'PT409') return new SyncError('STALE')
  if (value?.code === '42501') return new SyncError('NOT_MEMBER')
  if (value?.code === '55000') return new SyncError('STATE')
  if (value?.code === '22023' || value?.code === '54000') return new SyncError('INVALID')
  return new SyncError('OFFLINE')
}
