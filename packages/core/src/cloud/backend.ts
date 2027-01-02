// @@@backend-record - everything that belongs to the backend the app is on, as one record: the one the build was made
// with, or, for an address a person typed, the one that server declares (ownServer.ts). A feature whose entry is absent
// is not offered. Update feeds and the app market are not here: they deliver code to run, so only the build says where
// they are and a server cannot move them.
import { ownServer, type OwnServer } from './ownServer'

export const OFFICIAL_SITE_ORIGIN = 'https://gugu.nextmind.space'

export interface BackendRecord extends Partial<OwnServer> {
  cloudComputer?: string
  errorReporting?: string
  productEvents?: { host: string; key: string }
  /** The site signs in the same accounts, so the app may hand a signed-in person to it. */
  siteSharesLogin?: true
}

/** vite.config.mts bakes it (scripts/build/backend-record.mts). */
declare const __GUGU_BACKEND__: BackendRecord | undefined

/** A source run (unit tests, scripts) has no baked record and is on the official site. */
const UNBUILT: BackendRecord = { site: OFFICIAL_SITE_ORIGIN, google: true }

export function builtBackend(): BackendRecord {
  return typeof __GUGU_BACKEND__ === 'object' ? __GUGU_BACKEND__ : UNBUILT
}

/** The form a package, an installation and the app record a backend in: origin and path, no trailing slash. */
export function backendIdentity(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol)) throw new Error('Invalid server backend identity')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** The typed server, when it is another backend than the built one. Typing the built address changes no backend. */
export function otherBackend(): OwnServer | null {
  const own = ownServer()
  const built = builtBackend().url
  return own && !(built && backendIdentity(built) === backendIdentity(own.url)) ? own : null
}

export function backend(): BackendRecord {
  const own = otherBackend()
  if (!own) return builtBackend()
  return own.site ? { ...own, siteSharesLogin: true } : own
}
