import type { SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'

/** The account's vault in the cloud, as its functions keep it for one device: a write is refused unless it names the
 * version there. `since`: from which revision each pull asked. */
type Answer = Record<string, unknown> & { items: Record<string, unknown>[] }
export function passwordCloud() {
  let device: Record<string, unknown> | undefined, revision = 0
  const log: unknown[] = [], shares: unknown[] = [], items = new Map<string, Record<string, unknown>>()
  const since: unknown[] = [], writes: string[] = [], net = { offline: false, removed: false, gone: false, answer: (answer: Answer): Record<string, unknown> => answer, written: async () => {}, pulled: async () => {} }
  const rpc: SyncRpc = async (name, args) => {
    if (net.offline) throw new Error('offline')
    if (name === 'password_vault_request') return {}
    if (name === 'password_vault_initialize') {
      // As the real one: a second vault is refused, also while it wrongly says that there is none.
      if (device) throw Object.assign(new Error('exists'), { code: '55000' })
      device = { deviceId: args.p_device_id, publicKey: args.p_public_key, status: 'approved', scope: 'full', label: null, platform: null, hostKind: null, commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null }
      log.push(args.p_entry); shares.push({ itemId: null, epoch: 1, sealed: args.p_sealed_key }); await net.written(); return {}
    }
    if (name === 'password_vault_save' || name === 'password_vault_delete') {
      const itemId = String(args.p_item_id), version = Number(items.get(itemId)?.version ?? 0), deleted = name === 'password_vault_delete'
      if (version !== Number(args.p_expected_version)) throw Object.assign(new Error('stale'), { code: 'PT409' })
      items.set(itemId, { itemId, version: String(version + 1), epoch: 1, wrappedKey: deleted ? null : args.p_wrapped_key, ciphertext: deleted ? null : args.p_ciphertext, deleted, revision: String(++revision) })
      writes.push(name.slice('password_vault_'.length)); await net.written()
      return { version: String(version + 1), revision: String(revision) }
    }
    if (!device || net.gone) return { initialized: false }
    since.push(args.p_since)
    const answer = { initialized: true, epoch: 1, revision: String(revision), rotationRequired: false, recovery: false, recoveryPublicKey: null, devices: net.removed ? [] : [device],
      log: log.slice(Number(args.p_log_since)), shares, items: [...items.values()].filter(item => Number(item.revision) > Number(args.p_since)) }
    await net.pulled()
    return net.answer(answer)
  }
  return { rpc, since, writes, net,
    /** Nobody could open it any more, and it was dropped (password_vault_reset). */
    reset: () => { device = undefined; revision = 0; log.length = shares.length = 0; items.clear() },
    live: () => [...items.values()].filter(item => !item.deleted).length }
}
