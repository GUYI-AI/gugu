// @@@own-server - the state of the sign-in screen's server address box. One store, because the box, the form's
// button and the entry under it all read it.
import { useSyncExternalStore } from 'react'
import { ownServer } from '@gugu/core/cloud/ownServer'
import { edition } from '@gugu/edition/renderer'
import { rendererLogger } from '@/lib/platform/log'
import type { StoredLook } from '../../../shared/brand-storage'
import {
  OWN_SERVER_ADDRESS, typedAddress, type OwnServerFault, type OwnServerHost, type OwnServerScheme,
} from '../../../shared/own-server'

const log = rendererLogger('own-server')

type OwnServerPhase = 'idle' | 'checking' | 'found' | 'bad' | 'joining'
export interface OwnServerState {
  /** The server this app is running against; null for the built-in one. */
  server: string | null
  /** The box is taking an address. */
  open: boolean
  scheme: OwnServerScheme
  own: boolean
  address: string
  tail: string
  phase: OwnServerPhase
  fault: OwnServerFault | 'incomplete' | null
}

const TYPING_PAUSE_MS = 360
/** A check nobody asked for says nothing until the person has stopped for this long. */
const QUIET_MS = 900

export const ownServerHost = (): OwnServerHost | undefined =>
  (globalThis as { guguOwnServerHost?: OwnServerHost }).guguOwnServerHost
/** Over a signed-in window the server changes only where the host keeps every server's sign-ins (keepsSignIns). */
export const serverChosenHere = (overWindow: boolean | undefined): boolean => !overWindow || !!ownServerHost()?.keepsSignIns

const initial = (): OwnServerState => ({
  server: ownServer()?.url ?? null,
  open: false, scheme: 'https://', own: false, address: '', tail: '', phase: 'idle', fault: null,
})

let state: OwnServerState | null = null
const listeners = new Set<() => void>()
const read = () => state ??= initial()
const set = (patch: Partial<OwnServerState>) => {
  state = { ...read(), ...patch }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function useOwnServerState(): OwnServerState {
  return useSyncExternalStore(subscribe, read)
}

/** What the sign-in form needs: the server in use, whether an address is being typed, and the connect button. */
export function useOwnServerForm() {
  const { server, open, phase, address } = useOwnServerState()
  return {
    server,
    addressing: open && !server,
    ready: !!address && (phase === 'found' || phase === 'bad'),
    joining: phase === 'joining',
    submit: submitAddress,
  }
}

let pause: ReturnType<typeof setTimeout> | undefined
let scold: ReturnType<typeof setTimeout> | undefined
/** Every edit and every new check makes earlier answers stale. */
let turn = 0
let wanted = false
/** The pasted link that named the address in the box; any other edit drops it. */
let carried: string | undefined

function stop(): void {
  turn++
  wanted = false
  clearTimeout(pause)
  clearTimeout(scold)
}

const urlOf = () => read().scheme + read().address

async function check(): Promise<void> {
  const mine = ++turn
  const host = ownServerHost()!
  set({ phase: 'checking', fault: null })
  const answer = await host.probe(urlOf())
  if (mine !== turn) return
  if (answer.ok) {
    set({ phase: 'found' })
    if (wanted) await join()
  } else if (wanted) {
    wanted = false
    set({ phase: 'bad', fault: answer.fault })
  } else {
    set({ phase: 'idle' })
    scold = setTimeout(() => set({ phase: 'bad', fault: answer.fault }), QUIET_MS)
  }
}

/** What that server wears, to carry across the switch. The app's own look where it cannot be read. */
async function lookOf(url: string): Promise<StoredLook | null> {
  const read = edition.login.serverLook
  if (!read) return null
  try {
    const answer = await ownServerHost()!.probe(url)
    // Connecting says what is wrong with it.
    return answer.ok ? await read(answer.server) : null
  } catch (error) {
    log.warn({ error: String(error) }, 'server look not read')
    return null
  }
}

async function join(): Promise<void> {
  const mine = ++turn
  set({ phase: 'joining', fault: null })
  const url = urlOf(), look = await lookOf(url)
  if (mine !== turn) return
  // Success relaunches the app; only a refusal comes back.
  const host = ownServerHost()!
  const answer = await (look ? host.connect(url, carried, look) : carried ? host.connect(url, carried) : host.connect(url))
  if (mine === turn && !answer.ok) {
    wanted = false
    set(answer.fault === 'kept' ? { phase: 'found' } : { phase: 'bad', fault: answer.fault })
  }
}

export function typeAddress(raw: string, replaced = false): void {
  stop()
  const pasted = edition.login.serverLink?.(raw)
  carried = pasted?.link
  const next = pasted ? typedAddress(pasted.server, read(), true) : typedAddress(raw, read(), replaced)
  set({ ...next, phase: 'idle', fault: null })
  if (OWN_SERVER_ADDRESS.test(next.address)) pause = setTimeout(() => void check(), TYPING_PAUSE_MS)
}

/** The button or Enter. It may come before the check has finished. */
export function submitAddress(): void {
  const { phase, address } = read()
  if (phase === 'joining') return
  if (phase === 'found') return void join()
  if (phase === 'checking') {
    wanted = true
    return
  }
  stop()
  if (!OWN_SERVER_ADDRESS.test(address)) return set({ phase: 'bad', fault: 'incomplete' })
  wanted = true
  void check()
}

export function switchToHttp(): void {
  stop()
  set({ scheme: 'http://', own: true, phase: 'idle', fault: null })
  void check()
}

export function openAddress(): void {
  set({ open: true, fault: null, phase: 'idle' })
  if (OWN_SERVER_ADDRESS.test(read().address)) pause = setTimeout(() => void check(), TYPING_PAUSE_MS)
}

/** Back to the official sign-in: forget what was being typed, or leave the server already in use. */
export function leaveAddress(): void {
  stop()
  if (ownServer()) void ownServerHost()!.leave()
  else set({ open: false, phase: 'idle', fault: null })
}

/** Signed out of the box's server on the sign-in screen, tapping it types another address. */
export function editAddress(): void {
  stop()
  const { server } = read()
  if (!server) return
  const url = new URL(server)
  carried = undefined
  set({ server: null, open: true, scheme: `${url.protocol}//` as OwnServerScheme, own: url.protocol === 'http:', address: url.host, tail: '', phase: 'idle' })
}

