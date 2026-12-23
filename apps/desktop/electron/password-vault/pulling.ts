import type { VaultSync } from './sync'
import { hostCopy } from '../host-locale-store'
import { hostText } from '../../shared/host-localization'
interface VaultPullHost { presence(): 'active' | 'idle' | 'locked'; notify(title: string, body: string): void
  /** The owner's vault change hint (every write advances the head revision and says so): `changed` on each hint and on each
   * (re)subscription, so what was written while away is pulled too. Returns its stop, settled once it has left. */
  changes(changed: () => void): Promise<() => Promise<void>>
  /** The person may be at this machine now: Gugu came to the front, or the screen was unlocked. Returns its stop. */
  atMachine(listener: () => void): () => void }

const PAUSE_MS = 8_000

/** When the first request still waiting out its pause here ends it (ms from now), or undefined. */
function vaultPauseEnd(sync: Pick<VaultSync, 'view'>, seen: ReadonlyMap<string, number>) {
  const view = sync.view()
  if (view.state !== 'ready') return undefined
  const ends = view.requests.filter(request => request.stage === 'new' && seen.has(request.deviceId))
    .map(request => seen.get(request.deviceId)! + PAUSE_MS - Date.now()).filter(left => left >= 0)
  return ends.length ? Math.min(...ends) + 1 : undefined
}
async function claimVaultRequests(sync: Pick<VaultSync, 'view' | 'challenge'>, host: VaultPullHost, seen: Map<string, number>) {
  const view = sync.view()
  if (view.state !== 'ready') { seen.clear(); return }
  for (const id of seen.keys()) if (!view.requests.some(request => request.deviceId === id)) seen.delete(id)
  const presence = host.presence()
  for (const request of view.requests) {
    if (!seen.has(request.deviceId)) { seen.set(request.deviceId, Date.now()); host.notify(hostText(hostCopy().passwordVault.pullTitle, { device: request.label || hostCopy().passwordVault.pullNewDevice }), hostCopy().passwordVault.pullBody) }
    const waited = Date.now() - seen.get(request.deviceId)! > PAUSE_MS
    if (presence !== 'locked' && request.stage === 'new' && (presence === 'active' || waited) || presence === 'active' && request.stage === 'elsewhere')
      await sync.challenge(request.deviceId).catch(() => {})
  }
}

/** Pulls when the vault changed: at start, on each change hint and its (re)subscription, and when this device saved or the
 * settings page asked. Every step of joining is a write too (request, challenge, reveal, approve, refuse, dismiss), so the
 * other machine's step arrives as a hint as well. ❌ A poll: no round asks the backend unless something said it changed.
 * The one premise: a hint lost while the connection stays up leaves this device behind until the next write, reconnect or
 * the settings page; there is no timer to catch it. Failures wait for the next hint; nothing is shown.
 * A device asking to join is opened on the machine the person is at: at once where they are active, after a pause where
 * the screen is merely unlocked, never where it is locked; an active machine also takes over a request opened elsewhere.
 * Whether the person is here changes without any write: it is looked at again when they come to Gugu or unlock the
 * screen, and once when a request's pause ends. */
export function createVaultPulling(sync: Pick<VaultSync, 'view' | 'refresh' | 'challenge'>, host: VaultPullHost, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined, last = 0, stopped = false, forced = false
  let flight: Promise<void> | undefined
  const seen = new Map<string, number>()
  // A round pulls when forced (start, a hint, this device); every round looks at who is at this machine for a request.
  const run = async () => {
    if (signal.aborted || stopped) return
    try {
      if (forced) { forced = false; last = Date.now(); await sync.refresh() }
      await claimVaultRequests(sync, host, seen)
    } catch { /* offline or not signed in: the next hint retries */ }
    finally { const left = vaultPauseEnd(sync, seen); if (left !== undefined) schedule(left) }
  }
  const schedule = (delay: number) => {
    if (signal.aborted || stopped) return
    clearTimeout(timer); timer = setTimeout(() => {
      if (signal.aborted || stopped) return
      // A hint during a round is answered after it (its flag stays set): ❌ dropped, there is no later poll to catch it.
      if (flight) { void flight.then(() => schedule(0)); return }
      const pending = Promise.resolve().then(run)
      flight = pending
      const settled = () => { if (flight === pending) flight = undefined }
      void pending.then(settled, settled)
    }, delay); timer.unref?.()
  }
  const pull = () => { forced = true; schedule(0) }
  const hearing = host.changes(pull).catch(() => undefined)
  const away = host.atMachine(() => schedule(0))
  // The channel's leave is awaited (stop): the account shown again right after subscribes the same topic, and must not get
  // the channel still leaving (realtime-channel.ts) — its hints would never come.
  let left: Promise<void> | undefined
  const stopPulling = () => { stopped = true; clearTimeout(timer); away(); return left ??= hearing.then(stop => stop?.()) }
  signal.addEventListener('abort', () => { void stopPulling() }, { once: true })
  pull()
  return {
    /** The settings page or a prompt asked: pull soon, at most every 10 seconds. */
    soon: () => { if (Date.now() - last > 10_000) pull() },
    /** A local save: the first one creates the vault, so pull now. */
    now: pull,
    /** Abort the account first, then wait for the hint channel to have left and any in-flight sync file writes. */
    stop: async () => { await stopPulling(); await flight },
  }
}
