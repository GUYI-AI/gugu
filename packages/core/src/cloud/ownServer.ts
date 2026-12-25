// @@@own-server - the backend a person typed on the sign-in screen (a self-hosted installation). It replaces the
// backend this build was compiled with, and nothing may be sent to the compiled-in services while it is set.
// The desktop main process puts it in GUGU_OWN_SERVER for itself and its children; the renderer reads the copy the
// preload exposes. It is chosen once per process: changing it relaunches the app.
// A phone has no preload, and the bundle may build the sign-in client before any module of ours could publish a copy, so
// its choice is read from the WebView's storage by whoever asks first; changing it reloads the page.
import { CN_BUILD } from '../shared/region'

export interface OwnServer {
  url: string
  anonKey: string
}

export const OWN_SERVER_ENV = 'GUGU_OWN_SERVER'
export const PHONE_OWN_SERVER_KEY = 'gugu.own-server'

type Host = {
  guguOwnServer?: OwnServer | null
  Capacitor?: { isNativePlatform?: () => boolean }
  localStorage?: { getItem(key: string): string | null }
}

export function parseOwnServer(text: string | null | undefined): OwnServer | null {
  if (!text) return null
  const value = JSON.parse(text) as Partial<OwnServer> | null
  if (!value || typeof value.url !== 'string' || typeof value.anonKey !== 'string' || !value.url || !value.anonKey) {
    throw new Error('The saved server is missing its address or key')
  }
  return { url: value.url, anonKey: value.anonKey }
}

export function ownServer(): OwnServer | null {
  // The China build has one backend: a typed one would bring its own models.
  if (CN_BUILD) return null
  const host = globalThis as Host
  if (host.guguOwnServer !== undefined) return host.guguOwnServer
  if (host.Capacitor?.isNativePlatform?.()) return (host.guguOwnServer = parseOwnServer(host.localStorage?.getItem(PHONE_OWN_SERVER_KEY)))
  return typeof process === 'undefined' ? null : parseOwnServer(process.env?.[OWN_SERVER_ENV])
}
