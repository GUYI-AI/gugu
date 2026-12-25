import type { SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'

/** The account's vault in the cloud, as its functions keep it for one device: a write is refused unless it names the
 * version there. `since`: from which revision each pull asked. */
export function passwordCloud() {
  let device: Record<string, unknown> | undefined, revision = 0
  const log: unknown[] = [], shares: unknown[] = [], items = new Map<string, Record<string, unknown>>()
  const since: unknown[] = [], writes: string[] = [], net = { offline: false, written: async () => {}, pulled: async () => {} }
  const rpc: SyncRpc = async (name, args) => {
    if (net.offline) throw new Error('offline')
    if (name === 'password_vault_initialize') {
      device = { deviceId: args.p_device_id, publicKey: args.p_public_key, status: 'approved', scope: 'full', label: null, platform: null, hostKind: null, commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null }
      log.push(args.p_entry); shares.push({ itemId: null, epoch: 1, sealed: args.p_sealed_key }); return {}
    }
    if (name === 'password_vault_save' || name === 'password_vault_delete') {
      const itemId = String(args.p_item_id), version = Number(items.get(itemId)?.version ?? 0), deleted = name === 'password_vault_delete'
      if (version !== Number(args.p_expected_version)) throw Object.assign(new Error('stale'), { code: 'PT409' })
      items.set(itemId, { itemId, version: String(version + 1), epoch: 1, wrappedKey: deleted ? null : args.p_wrapped_key, ciphertext: deleted ? null : args.p_ciphertext, deleted, revision: String(++revision) })
      writes.push(name.slice('password_vault_'.length)); await net.written()
      return { version: String(version + 1), revision: String(revision) }
    }
    if (!device) return { initialized: false }
    since.push(args.p_since)
    const answer = { initialized: true, epoch: 1, revision: String(revision), rotationRequired: false, recovery: false, recoveryPublicKey: null, devices: [device],
      log: log.slice(Number(args.p_log_since)), shares, items: [...items.values()].filter(item => Number(item.revision) > Number(args.p_since)) }
    await net.pulled()
    return answer
  }
  return { rpc, since, writes, net }
}
