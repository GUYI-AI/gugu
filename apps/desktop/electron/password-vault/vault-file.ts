import { randomUUID } from 'node:crypto'
import { VaultError, type VaultDependencies } from './contracts'
import { openedJson, sealedJson, serialize } from './crypto'
import { VaultDisk } from './disk'
import { binding, documentSchema, hash, installationSchema, parse, payloadSchema, type Installation, type VaultDocument, type VaultPayload } from './schema'

function readJson(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString('utf8')) as unknown }
  catch { throw new VaultError('DATA_DAMAGED') }
  finally { bytes.fill(0) }
}
export class VaultFile {
  readonly owner: string
  readonly disk: VaultDisk
  #installationId?: string
  #installationPersisted = false
  #identityFailed = false
  constructor(private readonly dependencies: VaultDependencies) {
    this.owner = hash(dependencies.accountId)
    this.disk = new VaultDisk(dependencies.root, dependencies.assertPrivateStorageReady)
  }
  private get path(): string { return `${this.owner}/vault.json` }
  /** Beside the account in `owners` once its vault.json was in place: without that file it then has lost its passwords,
   * whatever else is gone with it. An entry of `owners` because every released Gugu keeps those it does not know. */
  private get finished(): string { return hash(this.dependencies.accountId + ':finished') }
  /** ❌ thrown: the vault is there and opens. The next opening writes it then. */
  private async finish(installation: Installation): Promise<void> {
    if (!installation.owners.includes(this.finished)) await this.register({ ...installation, owners: [...installation.owners, this.finished] }).catch(() => undefined)
  }
  assertInstallationIdentity(id: string): void {
    if (this.#identityFailed || this.#installationId !== id) throw new VaultError('WRONG_INSTALLATION')
  }
  /** Read/reserve only. No metadata, key, recovery material or directory is written here. */
  async prepareInstallationIdentity(): Promise<{ installationId: string; status: 'pending_setup' | 'persisted' }> {
    try { return { installationId: (await this.installation()).id, status: 'persisted' } }
    catch (error) { if (!(error instanceof VaultError) || error.code !== 'NOT_INITIALIZED') throw error }
    if (await this.traces('.')) throw new VaultError('DATA_DAMAGED')
    this.#installationId ??= randomUUID()
    return { installationId: this.#installationId, status: 'pending_setup' }
  }
  async installation(create = false): Promise<Installation> {
    if (this.#identityFailed) throw new VaultError('WRONG_INSTALLATION')
    const bytes = await this.disk.read('installation.json')
    if (bytes) {
      const value = parse(installationSchema, readJson(bytes))
      if (value.binding !== hash(this.dependencies.installationBinding)) { this.#identityFailed = true; throw new VaultError('WRONG_INSTALLATION') }
      if (this.#installationId && this.#installationId !== value.id) { this.#identityFailed = true; throw new VaultError('WRONG_INSTALLATION') }
      this.#installationId = value.id; this.#installationPersisted = true
      return value
    }
    if (this.#installationPersisted) throw new VaultError('DATA_MISSING')
    if (!create) throw new VaultError('NOT_INITIALIZED')
    if (await this.traces('.')) throw new VaultError('DATA_DAMAGED')
    this.#installationId ??= randomUUID()
    const value: Installation = { schema: 1, id: this.#installationId, binding: hash(this.dependencies.installationBinding), owners: [] }
    await this.register(value)
    this.#installationPersisted = true
    return value
  }
  /** The only writer of installation.json: never over another installation's, put there since it was looked for. */
  private register(value: Installation): Promise<void> {
    return this.disk.write('installation.json', serialize(value), async () => {
      const bytes = await this.disk.read('installation.json')
      if (bytes && parse(installationSchema, readJson(bytes)).id !== value.id) throw new VaultError('REPLACED')
    })
  }
  /** Whether a vault is or was in this folder, by the names ours goes by: an account's folder, its records, and any copy of
   * its files, whatever a person or a sync folder made of their names. What the system leaves (.DS_Store) is none. */
  private async traces(folder: string): Promise<boolean> { return (await this.disk.list(folder)).some(file => /^[0-9a-f]{64}$|^audit$|\.json/i.test(file)) }
  /** Whether this account ever had a vault here, asked when vault.json is not there. The registration alone does not say:
   * it is written first, and a process that stopped before vault.json was in place left it with nothing. That is a setup
   * to do again, with nothing in it to lose. A vault last opened by a Gugu that did not write `finished` is told by the
   * audit directory it has beside vault.json. */
  private async created(installation: Installation): Promise<boolean> {
    return installation.owners.includes(this.finished) || installation.owners.includes(this.owner) && await this.traces(this.owner)
  }
  async assertEmpty(): Promise<Installation> {
    const installation = await this.installation(true)
    const bytes = await this.disk.read(this.path)
    if (bytes) { bytes.fill(0); throw new VaultError('ALREADY_EXISTS') }
    return installation
  }
  async load(): Promise<VaultDocument> {
    const installation = await this.installation()
    const bytes = await this.disk.read(this.path)
    if (!bytes) throw new VaultError(await this.created(installation) ? 'DATA_MISSING' : 'NOT_INITIALIZED')
    const document = parse(documentSchema, readJson(bytes))
    if (!installation.owners.includes(this.owner)) throw new VaultError('DATA_DAMAGED')
    if (document.owner !== this.owner) throw new VaultError('WRONG_ACCOUNT')
    if (document.installationId !== installation.id) throw new VaultError('WRONG_INSTALLATION')
    await this.finish(installation)
    return document
  }
  payload(document: VaultDocument, key: Buffer): VaultPayload {
    return parse(payloadSchema, openedJson(key, document.payload, binding(document, 'data')))
  }
  async create(document: VaultDocument): Promise<void> {
    const installation = await this.assertEmpty()
    if (!installation.owners.includes(this.owner)) { installation.owners.push(this.owner); await this.register(installation) }
    await this.persist(document)
    await this.finish(installation)
  }
  /** The only writer of vault.json. Where the account's whole folder is gone, its registration goes back too: without it the
   * next start could not open this. */
  async persist(document: VaultDocument): Promise<void> {
    const registered = await this.disk.read('installation.json')
    if (!registered) await this.register({ schema: 1, id: document.installationId, binding: hash(this.dependencies.installationBinding), owners: [this.owner, this.finished] })
    registered?.fill(0)
    await this.disk.write(this.path, serialize(document), () => this.assertKept(document))
  }
  /** vault.json is still the vault `document` was opened from, or is not there. Another vault there came since (its files
   * were put back while an empty one was open): nothing of this one goes over it or among its records. Told by the vault's
   * own id alone, so an older or newer copy of the same vault passes. One that cannot be read is not written over either.
   * No file at all is written: there is nothing to lose there, and what is open here may be the only copy left. */
  async assertKept(document: VaultDocument): Promise<void> {
    const bytes = await this.disk.read(this.path)
    if (bytes && parse(documentSchema, readJson(bytes)).vaultId !== document.vaultId) throw new VaultError('REPLACED')
  }
  async setAside(folder: string): Promise<void> { await this.disk.move(folder); this.forget() }
  /** Another installation's files may be here now: read them as a new start would. */
  forget(): void { this.#installationId = undefined; this.#installationPersisted = false; this.#identityFailed = false }
  async make(key: Buffer, vaultId: string, payload: VaultPayload): Promise<VaultDocument> {
    const installation = await this.installation(true)
    this.disk.feature?.assertCurrent()
    const document: VaultDocument = { schema: 1, owner: this.owner, installationId: installation.id, vaultId,
      localKey: '', payload: { nonce: '', tag: '', ciphertext: '' } }
    document.localKey = await this.dependencies.keys.wrap(key, binding(document, 'local'))
    this.disk.feature?.assertCurrent()
    document.payload = sealedJson(key, payload, binding(document, 'data'))
    return document
  }
}
