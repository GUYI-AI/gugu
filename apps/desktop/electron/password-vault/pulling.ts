import type { VaultSync } from './sync'
import { hostCopy } from '../host-locale-store'
import { hostText } from '../../shared/host-localization'
interface VaultPullHost { presence(): 'active' | 'idle' | 'locked'; notify(title: string, body: string): void
  /** The owner's vault change hint (every write advances the head revision and says so): `changed` on each hint and on each
   * (re)subscription, so what was written while away is pulled too. Returns its stop. */
  changes(changed: () => void): Promise<() => void> }

/** Pulls when the vault changed: at start, on each change hint and its (re)subscription, and when this device saved or the
 * settings page asked. ❌ A poll while nothing happens: every signed-in Mac asked the head revision every 5 seconds.
 * Joining is the one exception: mid-handshake (a code on screen, a request waiting or comparing) the head revision is asked
 * every 3 seconds, so each step of the person going between the two machines shows at once; a request not opened yet is
 * looked at again every 3 seconds locally, so it waits out its pause on a merely unlocked machine and opens where the person
 * comes back. Failures wait for the next hint or round; nothing is shown.
 * A device asking to join is opened on the machine the person is at: at once where they are active, after a pause where
 * the screen is merely unlocked, never where it is locked; an active machine also takes over a request opened elsewhere. */
export function createVaultPulling(sync: Pick<VaultSync, 'view' | 'poll' | 'refresh' | 'challenge'>, host: VaultPullHost, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined, last = 0, stopped = false, forced = false
  let flight: Promise<void> | undefined
  const seen = new Map<string, number>()
  const urgent = () => {
    const view = sync.view()
    return view.state === 'joining' && !!view.code || view.state === 'ready' && view.requests.some(request => request.stage === 'waiting' || request.stage === 'compare')
  }
  /** A request this machine may still open: whether it does depends on the person at it, which changes without any write. */
  const openable = () => {
    const view = sync.view()
    return view.state === 'ready' && view.requests.some(request => request.stage === 'new' || request.stage === 'elsewhere')
  }
  const claim = async () => {
    const view = sync.view()
    if (view.state !== 'ready') { seen.clear(); return }
    for (const id of seen.keys()) if (!view.requests.some(request => request.deviceId === id)) seen.delete(id)
    const presence = host.presence()
    for (const request of view.requests) {
      if (!seen.has(request.deviceId)) { seen.set(request.deviceId, Date.now()); host.notify(hostText(hostCopy().passwordVault.pullTitle, { device: request.label || hostCopy().passwordVault.pullNewDevice }), hostCopy().passwordVault.pullBody) }
      const waited = Date.now() - seen.get(request.deviceId)! > 8_000
      if (presence !== 'locked' && request.stage === 'new' && (presence === 'active' || waited) || presence === 'active' && request.stage === 'elsewhere')
        await sync.challenge(request.deviceId).catch(() => {})
    }
  }
  // A round asks the backend when forced (start, a hint, this device) or mid-handshake; a round for a request waiting for
  // the person here only looks again at who is at this machine.
  let asking = false
  const run = async () => {
    if (signal.aborted || stopped) return
    try {
      const full = forced, ask = asking
      forced = false; asking = false
      if (full || ask && await sync.poll()) { last = Date.now(); await sync.refresh() }
      // Every round, not only after a pull: a request waits out its pause on a merely unlocked machine without any write.
      await claim()
    } catch { /* offline or not signed in: the next hint retries */ }
    finally { if (urgent()) schedule(3_000, true); else if (openable()) schedule(3_000, false) }
  }
  const schedule = (delay: number, ask: boolean) => {
    if (signal.aborted || stopped) return
    asking ||= ask
    clearTimeout(timer); timer = setTimeout(() => {
      if (signal.aborted || stopped) return
      // A hint during a round is answered after it (its flags stay set): ❌ dropped, there is no later poll to catch it.
      if (flight) { void flight.then(() => schedule(0, false)); return }
      const pending = Promise.resolve().then(run)
      flight = pending
      const settled = () => { if (flight === pending) flight = undefined }
      void pending.then(settled, settled)
    }, delay); timer.unref?.()
  }
  const pull = () => { forced = true; schedule(0, true) }
  const hearing = host.changes(pull).catch(() => undefined)
  const unhear = () => { void hearing.then(stop => stop?.()) }
  signal.addEventListener('abort', () => { stopped = true; clearTimeout(timer); unhear() }, { once: true })
  pull()
  return {
    /** The settings page or a prompt asked: pull soon, at most every 10 seconds. */
    soon: () => { if (Date.now() - last > 10_000) pull() },
    /** A local save: the first one creates the vault, so pull now. */
    now: pull,
    /** Abort the account first, then wait for any in-flight sync file writes. */
    stop: async () => { stopped = true; clearTimeout(timer); unhear(); await flight },
  }
}
