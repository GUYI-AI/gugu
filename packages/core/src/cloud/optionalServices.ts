// @@@installation-capabilities - which optional services this backend installation offers.
// The backend answers `public.capabilities()` (anon and signed-in) with `{ release, capabilities }`; a community
// installation answers no capabilities and the official one names each service it runs. Feature names decide
// visibility only: the server still checks every operation.
//
// Until the first answer arrives a window draws from the installation's last one (@@@server-answer); where it keeps none,
// nothing optional is offered. A failed read is logged by its caller and retried, never replaced by a guess.
// An answer is kept for the life of the process. What can change while it runs is asked for again where it is shown.
import { getSupabaseAnonKey, getSupabaseUrl } from './config'
import { type OwnServer } from './ownServer'
import { keepServerAnswer, keptServerAnswer, type ServerAnswer } from './serverAnswer'
import { egress } from '../shared/egress'
import { coreLogger } from '../log'

const log = coreLogger('installation-capabilities')

export const INSTALLATION_CAPABILITIES = [
  'billing', 'support', 'feedback', 'mobile_push', 'hosted_agents', 'cloud_computer', 'platform_models', 'collab_files',
] as const
/** An installation may name services beyond these; an edition asks for its own. */
export type InstallationCapability = typeof INSTALLATION_CAPABILITIES[number] | (string & NonNullable<unknown>)

export interface InstallationCapabilities {
  release: string
  capabilities: ReadonlySet<string>
}

// One backend per process (its URL is fixed by the build target), so one answer in hand per process.
let known: InstallationCapabilities | null = null
let reading: Promise<InstallationCapabilities> | null = null
const listeners = new Set<() => void>()

export function parseInstallationCapabilities(payload: unknown): InstallationCapabilities {
  const body = payload as { release?: unknown; capabilities?: unknown } | null
  if (!body || typeof body.release !== 'string' || !Array.isArray(body.capabilities)
    || body.capabilities.some(name => typeof name !== 'string')) {
    throw new Error('capabilities() answered an unexpected shape')
  }
  return { release: body.release, capabilities: new Set(body.capabilities as string[]) }
}

type CapabilitiesFetch = (input: string, init: RequestInit) => Promise<Response>
const overEgress: CapabilitiesFetch = (input, init) => egress.fetch(input, init)

async function askCapabilities(
  fetchImpl: CapabilitiesFetch, url = getSupabaseUrl(), anonKey = getSupabaseAnonKey(),
): Promise<unknown> {
  const response = await fetchImpl(`${url.replace(/\/+$/, '')}/rest/v1/rpc/capabilities`, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15_000),
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = payload && typeof (payload as { message?: unknown }).message === 'string' ? (payload as { message: string }).message : ''
    throw new Error(`capabilities() failed with HTTP ${response.status}${message ? ': ' + message : ''}`)
  }
  return payload
}

/**
 * @@@client-limit - the newest client version this installation supports (`max_client_version`), asked anew on every
 * call and never kept, so an upgraded server lets go at the next update check. null when it names none, and also when it
 * cannot be asked or its answer does not read: a client that gets ahead is better than one that is held for good.
 */
export async function readMaxClientVersion(onError: (error: unknown) => void, fetchImpl: CapabilitiesFetch = overEgress): Promise<string | null> {
  try {
    const payload = await askCapabilities(fetchImpl)
    parseInstallationCapabilities(payload)
    const version = (payload as { max_client_version?: unknown }).max_client_version ?? null
    if (version !== null && (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))) {
      throw new Error('capabilities() named a client version that is not x.y.z')
    }
    return version
  } catch (error) {
    onError(error)
    return null
  }
}

function publishCapabilities(value: InstallationCapabilities): void {
  known = value
  // @@@kept answer - a window that takes the host's snapshot never loads itself, so it is recorded here
  try {
    const storage = pageStorage()
    if (storage) keepServerAnswer(storage, getSupabaseUrl(), answerOf(value))
  } catch (err) {
    // A full or closed store costs the next start its head start, not this one its answer.
    log.warn({ err }, 'the answer was not kept for the next start')
  }
  for (const listener of [...listeners]) listener()
}

/** A copy of the current process's answer for a window opening on the same installation. Never persisted. */
export type InstallationSnapshot = { server: string; release: string; capabilities: string[] }

export function installationSnapshot(): InstallationSnapshot | null {
  if (!known) return null
  const url = new URL(getSupabaseUrl())
  if (url.username || url.password || url.search || url.hash) return null
  return { server: url.href, release: known.release, capabilities: [...known.capabilities] }
}

/** A window that already started its own read keeps it, even if the host answered first. */
export function acceptInstallationSnapshot(snapshot: InstallationSnapshot): void {
  if (known || reading || snapshot.server !== new URL(getSupabaseUrl()).href) return
  publishCapabilities(parseInstallationCapabilities(snapshot))
}

const answerOf = ({ release, capabilities }: InstallationCapabilities): ServerAnswer => ({ release, capabilities: [...capabilities] })

/** A server this app is not running on yet, asked before moving to it. */
export async function readServerAnswer(server: OwnServer, fetchImpl: CapabilitiesFetch = overEgress): Promise<ServerAnswer> {
  return answerOf(parseInstallationCapabilities(await askCapabilities(fetchImpl, server.url, server.anonKey)))
}

/** Node has no page storage: only a window keeps or reads an answer. */
const pageStorage = () => (globalThis as { window?: { localStorage?: Storage } }).window?.localStorage

// Read once: the same object each time, as useSyncExternalStore needs.
let kept: InstallationCapabilities | null | undefined
function lastAnswer(): InstallationCapabilities | null {
  if (kept !== undefined) return kept
  try {
    const storage = pageStorage()
    const answer = storage ? keptServerAnswer(storage, getSupabaseUrl()) : null
    return kept = answer && parseInstallationCapabilities(answer)
  } catch (err) {
    // This is read while drawing: a damaged entry counts as none kept, and the next answer is written over it.
    log.warn({ err }, 'the kept answer does not read')
    return kept = null
  }
}

/** Reads this installation's capabilities once; concurrent callers share one request, a failure lets the next retry. */
export function loadInstallationCapabilities(fetchImpl: CapabilitiesFetch = overEgress): Promise<InstallationCapabilities> {
  return known ? Promise.resolve(known) : refreshInstallationCapabilities(fetchImpl)
}

/** Asks the server again, whatever is already known. The answer in hand stands until the new one arrives, and after a
 *  failed read. */
export function refreshInstallationCapabilities(fetchImpl: CapabilitiesFetch = overEgress): Promise<InstallationCapabilities> {
  if (reading) return reading
  const promise = askCapabilities(fetchImpl).then(parseInstallationCapabilities)
  reading = promise
  promise.then(value => {
    if (reading !== promise) return
    reading = null
    publishCapabilities(value)
  }, () => { if (reading === promise) reading = null })
  return promise
}

/** Reads at startup and again after each failure, until this installation has answered once. */
export function startInstallationCapabilities(onError: (error: unknown) => void, retryMs = 30_000): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const attempt = () => {
    loadInstallationCapabilities().catch(error => {
      if (stopped) return
      onError(error)
      timer = setTimeout(attempt, retryMs)
    })
  }
  attempt()
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}

/** The installation's answer (in a window, its last one until it answers again), or null while there is none. */
export function installationCapabilities(): InstallationCapabilities | null {
  return known ?? lastAnswer()
}

export function subscribeInstallationCapabilities(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Synchronous check for UI and other sync paths: false until the installation has answered. */
export function hasCapability(name: InstallationCapability): boolean {
  return installationCapabilities()?.capabilities.has(name) ?? false
}

/** For async paths: waits for the installation's answer (a failed read throws). */
export async function capabilityOffered(name: InstallationCapability): Promise<boolean> {
  return (await loadInstallationCapabilities()).capabilities.has(name)
}

export function cloudComputerEnabled(): boolean {
  return hasCapability('cloud_computer')
}

export function platformModelsEnabled(): boolean {
  return hasCapability('platform_models')
}

/** Whether this installation runs official billing (memberships, credits, payments, referral rewards). */
export function officialServicesEnabled(): boolean {
  return hasCapability('billing')
}

/** Test seam: forget what was read. */
export function resetInstallationCapabilitiesForTest(value: InstallationCapabilities | null = null): void {
  reading = null
  kept = undefined
  known = value
  for (const listener of [...listeners]) listener()
}
