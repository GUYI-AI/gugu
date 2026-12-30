import { createHash } from 'node:crypto'
import type { SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'

// The account's vault in the cloud for several computers: who is let in, keys, entries and the recovery code, refused where
// identity.password_vault_* refuses. `passwordCloud` is the one computer's.
type Entry = { seq: number; body: string; signature: string }
type Device = { deviceId: string; publicKey: string; status: string; scope: string | null; commitment: string | null; approverDeviceId: string | null; approverNonce: string | null; deviceNonce: string | null }
type Item = { itemId: string; version: string; epoch: number; wrappedKey: string; ciphertext: string; deleted: boolean; revision: string }
type Share = { deviceId: string; itemId: null; epoch: number; sealed: string }
type Recovery = { publicKey: string; sealed: string; verifier?: string }
/** What the functions are called with, each its own part of it. */
interface Args {
  p_device_id: string; p_approver_device_id: string; p_caller_device_id: string; p_remove_device_ids: string[]; p_public_key: string; p_sealed_key: string; p_sealed: string; p_scope: string
  p_commitment: string; p_approver_nonce: string; p_device_nonce: string; p_entry: Entry; p_shares: { deviceId: string; sealed: string }[]; p_since: number; p_log_since: number; p_epoch: number
  p_item_id: string; p_expected_version: number; p_wrapped_key: string; p_ciphertext: string; p_items: { itemId: string; expectedVersion: number; wrappedKey: string; ciphertext: string }[]
  p_proof: string; p_verifier: string; p_recovery: { sealed: string; publicKey?: string; verifier?: string } | null
}
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })
const row = (deviceId: string, publicKey: string, status: string, commitment: string | null = null) => ({ deviceId, publicKey, status, scope: status === 'approved' ? 'full' : null,
  commitment, label: null, platform: null, hostKind: null, approverDeviceId: null, approverNonce: null, deviceNonce: null })
const none = () => ({ made: false, epoch: 1, revision: 0, rotation: false, recovery: null as Recovery | null, devices: [] as Device[], log: [] as Entry[], shares: [] as Share[], items: [] as Item[] })

export function passwordCloudMany() {
  let state = none()
  const calls: string[] = [], net = { offline: false, /** It says that there is none, wrongly. */ empty: false, before: async (_name: string): Promise<void> => {} }
  const device = (id: string) => state.devices.find(entry => entry.deviceId === id)
  const member = (id: string) => { if (device(id)?.status !== 'approved') throw refusal('42501', 'not an approved member') }
  const write = () => { if (!state.made) throw refusal('55000', 'vault is not initialized'); return ++state.revision }
  const append = (entry: Entry) => { if (entry.seq !== state.log.length + 1) throw refusal('PT409', 'membership changed'); state.log.push(entry) }
  const drop = (id: string) => { if (device(id)?.status === 'approved') state.rotation = true; state.devices = state.devices.filter(entry => entry.deviceId !== id); state.shares = state.shares.filter(share => share.deviceId !== id) }
  const share = (deviceId: string, sealed: string) => state.shares.push({ deviceId, itemId: null, epoch: state.epoch, sealed })
  const proven = (proof: string) => { if (state.recovery?.verifier !== createHash('sha256').update(Buffer.from(proof, 'base64')).digest('hex')) throw refusal('42501', 'recovery code does not match') }
  const functions: Record<string, (args: Args) => unknown> = {
    set_recovery: args => {
      member(args.p_device_id); write(); if (args.p_epoch !== state.epoch || state.recovery) throw refusal('40001', 'a recovery code exists')
      append(args.p_entry); state.recovery = { publicKey: args.p_public_key, verifier: args.p_verifier, sealed: args.p_sealed }
    },
    recovery_begin: args => { proven(args.p_proof); return { epoch: state.epoch, sealed: state.recovery!.sealed } },
    recover: args => {
      const revision = String(write()); proven(args.p_proof); append(args.p_entry); state.devices = state.devices.filter(entry => entry.deviceId !== args.p_device_id)
      state.shares = state.shares.filter(entry => entry.deviceId !== args.p_device_id)
      state.devices.push(row(args.p_device_id, args.p_public_key, 'approved')); share(args.p_device_id, args.p_sealed_key); state.recovery = null
      return { epoch: state.epoch, revision }
    },
    state: args => !state.made || net.empty ? { initialized: false } : { initialized: true, epoch: state.epoch, revision: String(state.revision), rotationRequired: state.rotation, recovery: !!state.recovery,
      recoveryPublicKey: state.recovery?.publicKey ?? null, devices: state.devices, log: state.log.filter(entry => entry.seq > args.p_log_since),
      shares: state.shares.filter(entry => entry.deviceId === args.p_device_id && entry.epoch === state.epoch).map(({ deviceId: _device, ...entry }) => entry),
      items: device(args.p_device_id)?.status === 'approved' ? state.items.filter(item => Number(item.revision) > args.p_since) : [] },
    initialize: args => {
      if (state.made) throw refusal('55000', 'vault already exists')
      state.made = true; state.revision = 1; append(args.p_entry); state.devices.push(row(args.p_device_id, args.p_public_key, 'approved')); share(args.p_device_id, args.p_sealed_key)
      return { epoch: 1, revision: '1' }
    },
    request: args => {
      write()
      const prior = device(args.p_device_id)
      if (prior && prior.publicKey === args.p_public_key && prior.status !== 'pending') return { status: prior.status }
      drop(args.p_device_id); state.devices.push(row(args.p_device_id, args.p_public_key, 'pending', args.p_commitment))
      return { status: 'pending' }
    },
    challenge: args => { member(args.p_approver_device_id); write(); Object.assign(device(args.p_device_id)!, { approverDeviceId: args.p_approver_device_id, approverNonce: args.p_approver_nonce }) },
    reveal: args => { write(); device(args.p_device_id)!.deviceNonce = args.p_device_nonce },
    dismiss: args => { write(); if (device(args.p_device_id)?.status === 'pending') drop(args.p_device_id) },
    refuse: args => { member(args.p_caller_device_id); write(); Object.assign(device(args.p_device_id)!, { status: 'refused', commitment: null, approverDeviceId: null, approverNonce: null, deviceNonce: null }) },
    approve: args => {
      member(args.p_approver_device_id); write(); append(args.p_entry); Object.assign(device(args.p_device_id)!, { status: 'approved', scope: args.p_scope })
      for (const entry of args.p_shares) share(entry.deviceId, entry.sealed)
    },
    reset: () => {
      write()
      if (state.recovery || state.devices.some(entry => entry.status === 'approved')) throw refusal('55000', 'an approved device or the recovery code can still open the vault')
      state = none()
    },
    save: args => {
      member(args.p_device_id)
      const item = state.items.find(entry => entry.itemId === args.p_item_id), version = Number(item?.version ?? 0)
      if (version !== args.p_expected_version || args.p_epoch !== state.epoch) throw refusal('PT409', 'item changed')
      const revision = String(write()), next = { itemId: args.p_item_id, version: String(version + 1), epoch: state.epoch, wrappedKey: args.p_wrapped_key, ciphertext: args.p_ciphertext, deleted: false, revision }
      state.items = [...state.items.filter(entry => entry !== item), next]
      return { version: next.version, revision }
    },
    rotate: args => {
      member(args.p_device_id)
      if (args.p_epoch !== state.epoch || args.p_items.length !== state.items.filter(item => !item.deleted).length) throw refusal('PT409', 'items changed')
      append(args.p_entry); for (const id of args.p_remove_device_ids) drop(id)
      const revision = String(write()); state.epoch++; state.rotation = false; state.shares = []
      for (const { itemId, expectedVersion, wrappedKey, ciphertext } of args.p_items) Object.assign(state.items.find(item => item.itemId === itemId)!, { version: String(expectedVersion + 1), epoch: state.epoch, wrappedKey, ciphertext, revision })
      for (const entry of args.p_shares) share(entry.deviceId, entry.sealed)
      state.recovery = args.p_recovery && { ...state.recovery!, ...args.p_recovery }
      return { epoch: state.epoch, revision }
    },
  }
  const rpc: SyncRpc = async (name, args) => {
    const call = name.slice('password_vault_'.length); calls.push(call)
    if (net.offline) throw new Error('offline')
    await net.before(call)
    const run = functions[call]
    if (!run) throw refusal('PGRST202', `no ${name}`)
    return structuredClone(await run(structuredClone(args) as unknown as Args))
  }
  return { rpc, calls, net,
    /** Settings → 设备 on any computer (identity.remove_device). */
    remove: (id: string) => { write(); drop(id) },
    /** What it holds for one computer is not there (yet); the answer brings it. */
    withhold: (id: string) => { const kept = state.shares.filter(entry => entry.deviceId === id); state.shares = state.shares.filter(entry => entry.deviceId !== id); return () => { state.shares.push(...kept) } },
    /** One entry there does not open any more. */
    spoil: () => { state.items[0]!.ciphertext = 'AAAA' + String(state.items[0]!.ciphertext).slice(4) },
    /** A recovery code was set by a computer that had them. */
    code: () => { state.recovery = { publicKey: 'A'.repeat(43) + '=', sealed: '' } },
    members: () => state.devices.map(({ deviceId, status }) => `${deviceId}:${status}`).sort(), live: () => state.items.filter(item => !item.deleted).length, get made() { return state.made } }
}
