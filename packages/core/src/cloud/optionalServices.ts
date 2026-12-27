// @@@installation-capabilities - which optional services this backend installation offers.
// The backend answers `public.capabilities()` (anon and signed-in) with `{ release, capabilities }`; a community
// installation answers no capabilities and the official one names each service it runs. Feature names decide
// visibility only: the server still checks every operation.
//
// Until the first answer arrives nothing optional is offered; a failed read is logged by its caller and retried,
// never replaced by a guess.
import { getSupabaseAnonKey, getSupabaseUrl } from './config'
import { egress } from '../shared/egress'

export const INSTALLATION_CAPABILITIES = [
  'billing', 'support', 'feedback', 'mobile_push', 'hosted_agents', 'cloud_computer', 'platform_models', 'collab_files', 'phone_sign_in',
] as const
/** An installation may name services beyond these; an edition asks for its own. */
export type InstallationCapability = typeof INSTALLATION_CAPABILITIES[number] | (string & NonNullable<unknown>)

export interface InstallationCapabilities {
  release: string
  capabilities: ReadonlySet<string>
}

// One backend per process (its URL is fixed by the build target), so one answer per process.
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

/** Reads this installation's capabilities once; concurrent callers share one request, a failure lets the next retry. */
export function loadInstallationCapabilities(fetchImpl: (input: string, init: RequestInit) => Promise<Response> = (input, init) => egress.fetch(input, init)): Promise<InstallationCapabilities> {
  if (known) return Promise.resolve(known)
  if (reading) return reading
  const promise = (async () => {
    const url = getSupabaseUrl()
    const anonKey = getSupabaseAnonKey()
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
    return parseInstallationCapabilities(payload)
  })()
  reading = promise
  promise.then(value => {
    if (reading !== promise) return
    reading = null
    known = value
    for (const listener of [...listeners]) listener()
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

/** The installation's answer, or null while it is not known yet. */
export function installationCapabilities(): InstallationCapabilities | null {
  return known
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
  known = value
  for (const listener of [...listeners]) listener()
}
