import { rendererLogger } from '../log'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
import { tellEach } from './tellEach'

/**
 * @@@link - whether this document can reach the backend, in one place (SPEC 2.2). It is told facts (an answer, a failure,
 * the socket, the OS, the person's return) and decides; it asks nothing of the network.
 *
 * `up`: something was answered since the last sign of a break. `down`: the OS says offline, or a request got no answer
 * while no socket was open. `unknown`: the socket fell and nothing has been asked since; then nothing goes on a timer,
 * and what a person does still goes once and settles it.
 *
 * "Back" is the change from not up to up, whatever proved it. It is said once per change, and once the sign-in can be
 * used: an expired one is renewed first.
 *
 * @@@writes-first - what back brings, in order: the connection and what the person wrote (`onBack`), then what is read again
 * (`onReadAgain`, `onLook`). The reads are large and share the line with the answer the person waits for, so they follow
 * once what was sent in `onBack` (`first`) has its answers, or after WRITES_MS. Nothing to send: in the same moment. What
 * else says that something is to be read (a channel that stands, a retry that is due) waits with them: `writing`.
 */
const WRITES_MS = 3_000

type LinkState = 'up' | 'down' | 'unknown'
/** `served`: answered with success (2xx). `answered`: answered at all, a refusal and a 500 too. */
type Outcome = 'served' | 'answered' | 'failed'
/** Who said so. */
type Source = 'os' | 'request' | 'socket'

const log = rendererLogger('connection/link')

const signal = () => {
  const listeners = new Set<() => void>()
  return {
    say: (): void => tellEach(listeners, listener => listener()),
    on: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

export type Link = ReturnType<typeof createLink>

export function createLink(at: { online: boolean; expired: () => boolean; onCredential: (listener: () => void) => void }) {
  let online = at.online
  let state: LinkState = online ? 'up' : 'down'
  let socketOpen = false
  /** Counts the proofs that the link is up: a request sent before the last one says nothing by failing. */
  let proofs = 0
  /** Counts the signs of a break while it was up: what was sent since the last one is not in doubt. */
  let breaks = 0
  /** Back, and not yet said: the sign-in has expired and is being renewed. */
  let owed = false
  /** What was written goes out first: the writes its return waits for, until its reads are told. */
  let writes: Promise<unknown>[] | null = null
  /** Who may be waiting for the link: the person looking, what they wrote. */
  const waiting = new Set<() => boolean>()
  const changed = signal(), up = signal(), back = signal(), readAgain = signal(), look = signal(), returned = signal(), served = signal(), acted = signal(), read = signal()

  function settle(): void {
    if (!owed || state !== 'up' || at.expired()) return
    owed = false
    const mine: Promise<unknown>[] = writes = []
    const tell = (): void => {
      if (writes !== mine) return // told, or it broke since: the next return reads
      writes = null
      readAgain.say()
      look.say()
      read.say()
    }
    back.say()
    if (mine.length === 0) { tell(); return }
    const late = setTimeout(tell, WRITES_MS)
    void Promise.allSettled(mine).then(() => { clearTimeout(late); tell() })
  }
  function proved(by: Source): void {
    proofs += 1
    online = true // whatever the OS said before: some machines say offline while requests are answered
    if (state === 'up') return
    log.info({ was: state, by }, 'link up')
    state = 'up'
    owed = true
    changed.say()
    up.say()
    settle()
  }
  function broke(to: 'down' | 'unknown', by: Source): void {
    if (state === to) return
    log.info({ was: state, by }, `link ${to}`)
    if (state === 'up') breaks += 1
    state = to
    writes = null
    changed.say()
  }
  at.onCredential(settle)

  return {
    state: (): LinkState => state,
    online: (): boolean => online,
    os(now: boolean): void {
      if (now) { proved('os'); return }
      online = false
      broke('down', 'os')
    },
    /** A request goes out; tell the answer (any HTTP status, success apart) or that none came. One its caller gave up says nothing. */
    request(): (outcome: Outcome) => void {
      const sent = proofs
      return (outcome) => {
        if (outcome === 'failed') { if (sent === proofs && !socketOpen) broke('down', 'request'); return }
        proved('request')
        if (outcome === 'served') served.say()
      }
    },
    socketOpened(): void { socketOpen = true; proved('socket') },
    /** The open socket answered a heartbeat while the link is not up (the OS said offline): an answer as any other. While it
     * is up, a heartbeat changes nothing. */
    socketAnswered(): void { if (socketOpen && state !== 'up') proved('socket') },
    /** How many proofs so far: a moment to compare with. */
    proofs: (): number => proofs,
    /** How many breaks so far: the same number, and nothing broke in between. */
    breaks: (): number => breaks,
    /**
     * The socket is over, broken at `since` or later. The link is in doubt only if nothing proved it after that, and only
     * if the channels had been answered (`stood`): a server that keeps dropping new connections is no string of returns.
     */
    socketEnded(stood: boolean, since: number): void {
      socketOpen = false
      if (stood && since === proofs && state === 'up') broke('unknown', 'socket')
    },
    /** The person came back to the app. With pushes arriving nothing was missed; without them the screen is read once. */
    appReturned(): void {
      returned.say()
      if (!socketOpen && online && !writes) look.say()
    },
    /** The state is another one: for what draws it. */
    onChange: changed.on,
    /** The link is up again; the sign-in may have expired. For what renews it; everything else waits for `onBack`. */
    onUp: up.on,
    onBack: back.on,
    /** While `onBack` is told: the reads wait for these (@@@writes-first). */
    first(written: Promise<unknown>): void { writes?.push(written) },
    /** Back, and what was written is still on its way: nothing is read again yet. */
    writing: (): boolean => writes !== null,
    /** Back, and what was written has gone: what is to be read again. */
    onReadAgain: readAgain.on,
    /** `writing` is over and what is to be read again was told: for what held back meanwhile. */
    onRead: read.on,
    /** Somebody who may be waiting for the link: while one is, its return is looked for more often (@@@waited-for). */
    waitsWhile(who: () => boolean): () => void { waiting.add(who); return () => { waiting.delete(who) } },
    waitedFor: (): boolean => [...waiting].some(who => who()),
    /** The person wrote something, or sent it again. */
    acted: acted.say,
    onActed: acted.on,
    /** Each request answered with success. It says nothing new of the link; for what only a working backend can take. */
    onServed: served.on,
    /** What is on screen is to be read again: the link is back, or the person is, while pushes are down. */
    onLook: look.on,
    /** The person came back to the app, whatever the link. */
    onReturn: returned.on,
  }
}

/** Compared with the local clock, which is the one `expires_at` is kept in (authBoundedFetch, @@@local-clock-expiry). */
export const signInExpired = (): boolean => {
  const expiresAt = getRendererSession()?.expires_at
  return !!expiresAt && expiresAt * 1_000 <= Date.now()
}

export const link: Link = createLink({
  online: typeof navigator === 'undefined' || navigator.onLine !== false,
  expired: signInExpired,
  onCredential: observeRendererSession,
})
