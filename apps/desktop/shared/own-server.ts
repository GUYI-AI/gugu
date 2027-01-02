// @@@own-server - what the sign-in screen and the desktop host share: how typed text becomes an address, and why a
// server could not be used.
import type { OwnServer } from '@gugu/core/cloud/ownServer'
import type { ServerAnswer } from '@gugu/core/cloud/serverAnswer'
import type { StoredLook } from './brand-storage'

export type OwnServerScheme = 'https://' | 'http://'
export type OwnServerFault =
  | 'offline' | 'not-found' | 'refused' | 'no-https' | 'silent' | 'cert-expired' | 'cert' | 'broken' | 'old' | 'no-gugu'
  /** The server is fine; the person chose to stay on the one in use. */
  | 'kept'
export type OwnServerProbe = { ok: true; server: OwnServer } | { ok: false; fault: OwnServerFault }

export interface OwnServerHost {
  /**
   * Every server's sign-ins are kept: moving to another signs nobody out, so the person may move while signed in.
   * Absent: leaving a server signs its account out first.
   */
  keepsSignIns?: true
  probe(url: string): Promise<OwnServerProbe>
  /**
   * Saves the server and relaunches into it. Answers only when the server could not be used. The desktop opens
   * `link`, one of the app's own, once it runs against that server; it is handed over, never saved.
   * `look` is what that server wears before sign-in: it is on from the first frame there.
   */
  connect(url: string, link?: string, look?: StoredLook): Promise<OwnServerProbe>
  /** The agents a relaunch would interrupt; null when that cannot be told. The desktop only. */
  busyAgents?(): Promise<number | null>
  /** Forgets the server and relaunches into the built-in one. */
  leave(): Promise<void>
}

export const OWN_SERVER_PROBE_CHANNEL = 'own-server:probe'
export const OWN_SERVER_CONNECT_CHANNEL = 'own-server:connect'
export const OWN_SERVER_LEAVE_CHANNEL = 'own-server:leave'
export const OWN_SERVER_BUSY_CHANNEL = 'own-server:busy-agents'
export const OWN_SERVER_CURRENT_CHANNEL = 'own-server:current'
export const OWN_SERVER_LOOK_CHANNEL = 'own-server:look'

/** What the desktop host hands the first page on a server it has just moved to. */
export interface BroughtAlong { url: string; look?: StoredLook; answer?: ServerAnswer }

/** Something worth asking: a domain, an IPv4 address or localhost, with an optional port. */
export const OWN_SERVER_ADDRESS = /^(localhost|\d{1,3}(\.\d{1,3}){3}|([\p{L}\d-]+\.)+\p{L}{2,})(:\d{1,5})?$/u

export interface TypedAddress {
  address: string
  scheme: OwnServerScheme
  /** The person wrote the scheme themselves. */
  own: boolean
  /** A pasted path or query, which is not part of the server's address. */
  tail: string
}

/**
 * One edit of the address box. Punctuation a Chinese input method produces becomes URL punctuation, and the scheme
 * and any path are taken out of the text. `replaced` means the whole box was overwritten.
 */
export function typedAddress(raw: string, before: Pick<TypedAddress, 'scheme' | 'own'>, replaced = false): TypedAddress {
  let value = raw.normalize('NFKC').replace(/[。｡]/g, '.').replace(/、/g, '/').replace(/\s+/g, '')
  let scheme: OwnServerScheme = replaced ? 'https://' : before.scheme
  let own = replaced ? false : before.own
  let tail = ''
  const written = /^(https?):\/\//i.exec(value)
  if (written) {
    scheme = `${written[1]!.toLowerCase()}://` as OwnServerScheme
    own = true
    value = value.slice(written[0].length)
  }
  // Half a scheme ("https:/") is still being typed, not a path.
  const cut = /^https?:\/?(?!\/)/i.test(value) ? -1 : value.search(/[/?#]/)
  if (cut > 0) {
    tail = value.slice(cut)
    value = value.slice(0, cut)
  }
  if (!value && !written) {
    scheme = 'https://'
    own = false
  }
  return { address: value, scheme, own, tail }
}

/**
 * Why a request got no HTTP answer. The reason names either Chromium's error (net::ERR_…) or Node's code, depending
 * on which network backend the egress uses in this process.
 */
export function faultOfNetworkError(reason: string, url: string): OwnServerFault {
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETUNREACH|ENETDOWN/.test(reason)) return 'offline'
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(reason)) return 'not-found'
  if (/ERR_CONNECTION_REFUSED|ERR_UNSAFE_PORT|ECONNREFUSED/.test(reason)) return 'refused'
  if (/ERR_CERT_DATE_INVALID|CERT_HAS_EXPIRED/.test(reason)) return 'cert-expired'
  if (/ERR_CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT/.test(reason)) return 'cert'
  if (/ERR_SSL_|EPROTO|wrong version number|packet length too long/i.test(reason) && url.startsWith('https:')) return 'no-https'
  return 'silent'
}

const PROBE_TIMEOUT_MS = 8_000
export type ProbeFetch = (url: string, init: { signal: AbortSignal; cache: 'no-store'; redirect: 'error'; headers?: Record<string, string> }) => Promise<Response>

/** The website a server declares, as an origin. Links, sign-ins and account hand-offs go there, so https only. */
function declaredSite(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === 'https:' ? url.origin : undefined
}

function serverUrl(input: string): string {
  const url = new URL(input)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('A server address is http or https')
  return url.origin
}

/** Asks the address for its public key and what it declares; anything else it answers says why it cannot be used. */
export async function probeServer(
  input: string, fetchImpl: ProbeFetch, causeOf: (error: unknown) => unknown = () => undefined,
): Promise<OwnServerProbe> {
  const url = serverUrl(input)
  const ask = (path: string, headers?: Record<string, string>) => fetchImpl(`${url}${path}`,
    { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: 'no-store', redirect: 'error', ...(headers ? { headers } : {}) })
  let response: Response
  try {
    response = await ask('/functions/v1/server-info')
  } catch (error) {
    const reason = `${String(error)} ${String((error as { cause?: unknown }).cause ?? '')} ${causeOf(error) ?? ''}`
    return { ok: false, fault: faultOfNetworkError(reason, url) }
  }
  if (response.status >= 500) return { ok: false, fault: 'broken' }
  const body = (await response.json().catch(() => null)) as { service?: unknown; anonKey?: unknown; site?: unknown; relay?: unknown; serverDownload?: unknown } | null
  if (response.ok && body?.service === 'gugu' && typeof body.anonKey === 'string' && body.anonKey) {
    const server: OwnServer = { url, anonKey: body.anonKey }
    if (typeof body.relay === 'string' && body.relay) server.relay = body.relay
    if (typeof body.serverDownload === 'string' && body.serverDownload.startsWith('https://')) server.serverDownload = body.serverDownload
    const site = declaredSite(body.site)
    if (!site) return { ok: true, server }
    server.site = site
    // Google sign-in returns through the site, so it is asked about only where there is one.
    const settings = await ask('/auth/v1/settings', { apikey: body.anonKey })
      .then(async answer => answer.ok ? await answer.json() as { external?: { google?: unknown } } : null, () => null)
      .catch(() => null)
    if (!settings) return { ok: false, fault: 'broken' }
    if (settings.external?.google === true) server.google = true
    return { ok: true, server }
  }
  // A Supabase project without the function is a Gugu that has not been upgraded, or not one at all. Auth answers
  // there either way, with 401 for the missing key.
  const auth = response.status === 404 ? await ask('/auth/v1/health').then(r => r.status, () => 0) : 0
  return { ok: false, fault: auth === 200 || auth === 401 ? 'old' : 'no-gugu' }
}
