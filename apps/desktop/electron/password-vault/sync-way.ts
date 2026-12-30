import type { RemoteState } from './sync'

/**
 * What a device can still do that cannot get at the passwords: its key or its password files do not open, or it waits to be
 * let in.
 * retry: the cloud gave no answer that counts, so nothing is known, least of all that nobody else has them.
 * empty: the cloud has no passwords; it can only go on without them.
 * restore: the cloud gives them to this device's key; only the files here do not open.
 * join: another computer that has them can let it in; so can the recovery code, where there is one.
 * recover: only the recovery code can. ❌ said as `join`: no computer is there to allow it.
 * reset: no other computer and no code can open them any more. A second system user of this computer is not seen: the cloud
 * knows both by one device id. ❌ said from anything but the cloud's own word: it leads to deleting them there.
 */
export type WayOut = 'retry' | 'empty' | 'restore' | 'join' | 'recover' | 'reset'

/** `answer`: what the cloud said just now, undefined where it said nothing or nothing that this version knows. `publicKey`:
 * this device's key, where it opens. */
export function wayOut(answer: RemoteState | { initialized: false } | undefined, deviceId: string, publicKey?: string): WayOut {
  if (!answer) return 'retry'
  if (!answer.initialized) return 'empty'
  const approved = answer.devices.filter(device => device.status === 'approved')
  if (publicKey !== undefined && approved.some(device => device.deviceId === deviceId && device.publicKey === publicKey)) return 'restore'
  // Its own row under a key that is gone lets nobody in. The cloud refuses a reset on the same two conditions.
  // ❌ asked for its scope: a `granted` one could let nobody in either, but there is none (`VaultSyncOptions.scopeFor`).
  if (approved.some(device => device.deviceId !== deviceId)) return 'join'
  return answer.recovery ? 'recover' : 'reset'
}
