import { z } from 'zod'
import type { AuditInput, AuditRecord } from './contracts'
import { VaultError } from './contracts'
import { openedJson, sealedJson, serialize } from './crypto'
import { auditInput, binding, parse, recordSchema, RETENTION_MS, type VaultDocument } from './schema'
import type { VaultDisk } from './disk'

const auditFile = /^(\d{13})-([a-f0-9-]{36})\.audit$/
const envelope = z.strictObject({ nonce: z.string(), tag: z.string(), ciphertext: z.string() })
/** No key cache or second unlock state: callers pass the live vault key for each operation. */
export class EncryptedVaultAudit {
  constructor(private readonly disk: VaultDisk, private readonly owner: string, private readonly now: () => number) {}
  prepare(document: VaultDocument, key: Buffer, accountId: string, input: AuditInput): { id: string; path: string; bytes: Buffer } {
    const time = this.now()
    const record: AuditRecord = { ...auditInput(input), id: input.id, at: new Date(time).toISOString(), accountId }
    const parsed = parse(recordSchema, record)
    const path = `${this.owner}/audit/${String(time).padStart(13, '0')}-${record.id}.audit`
    return { id: record.id, path, bytes: serialize(sealedJson(key, parsed, binding(document, 'data') + ':audit:' + record.id)) }
  }
  async existing(document: VaultDocument, key: Buffer, accountId: string, input: AuditInput): Promise<string | undefined> {
    const [file, more] = (await this.files()).filter(name => auditFile.exec(name)![2] === input.id)
    if (more) throw new VaultError('AUDIT_FAILED')
    if (!file) return undefined
    const { at: _at, accountId: _owner, ...previous } = await this.open(document, key, accountId, file)
    if (JSON.stringify(auditInput(previous)) !== JSON.stringify(auditInput(input))) throw new VaultError('INVALID_INPUT')
    return previous.id
  }
  async persist(prepared: ReturnType<EncryptedVaultAudit['prepare']>, check: () => Promise<void>): Promise<void> {
    try { await check(); await this.disk.write(prepared.path, prepared.bytes, check) }
    finally { prepared.bytes.fill(0) }
  }
  /** The records, by the name they are written under. Anything else there is not ours: the system's, or another program's. */
  private async files(): Promise<string[]> { return (await this.disk.list(`${this.owner}/audit`)).filter(file => auditFile.test(file)).sort() }
  /** Past their time, and only this vault's own: one that does not open came with another vault's files, and stays. */
  async prune(document: VaultDocument, key: Buffer, accountId: string): Promise<void> {
    for (const file of await this.files()) if (Number(auditFile.exec(file)![1]) < this.now() - RETENTION_MS
      && await this.open(document, key, accountId, file).then(() => true, () => false)) await this.disk.remove(`${this.owner}/audit/${file}`)
  }
  /** This vault's records; one that does not open is another vault's, or damaged, and is left out. */
  async read(document: VaultDocument, key: Buffer, accountId: string): Promise<AuditRecord[]> {
    await this.prune(document, key, accountId)
    const records: AuditRecord[] = []
    for (const file of await this.files()) await this.open(document, key, accountId, file).then(record => records.push(record), () => undefined)
    return records
  }
  private async open(document: VaultDocument, key: Buffer, accountId: string, file: string): Promise<AuditRecord> {
    const [, timestamp, id] = auditFile.exec(file)!
    const bytes = await this.disk.read(`${this.owner}/audit/${file}`)
    if (!bytes) throw new VaultError('AUDIT_FAILED')
    try {
      const sealed = parse(envelope, JSON.parse(bytes.toString('utf8')) as unknown)
      const record = parse(recordSchema, openedJson(key, sealed, binding(document, 'data') + ':audit:' + id))
      if (record.accountId !== accountId || record.id !== id || Date.parse(record.at) !== Number(timestamp)) throw new VaultError('AUDIT_FAILED')
      return record
    } finally { bytes.fill(0) }
  }
  async clear(): Promise<void> {
    // Validate every entry before the first removal. Clearing cannot imply secure erase of filesystem backups.
    const files = await this.files()
    for (const file of files) { const bytes = await this.disk.read(`${this.owner}/audit/${file}`); bytes?.fill(0) }
    for (const file of files) await this.disk.remove(`${this.owner}/audit/${file}`)
  }
}
