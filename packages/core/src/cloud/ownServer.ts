// @@@own-server - the backend a person typed on the sign-in screen (a self-hosted installation). It replaces the
// backend this build was compiled with, and nothing may be sent to the compiled-in services while it is set.
// The desktop main process puts it in GUGU_OWN_SERVER for itself and its children; the renderer reads the copy the
// preload exposes. It is chosen once per process: changing it relaunches the app.
// A phone has no preload, and the bundle may build the sign-in client before any module of ours could publish a copy, so
// its choice is read from the WebView's storage by whoever asks first; changing it reloads the page.
export interface OwnServer {
  url: string
  anonKey: string
  /** What the server says about itself, asked with its key (shared/own-server.ts). Absent: it has none. */
  site?: string
  relay?: string
  google?: true
  /** Where server packages built for this server are published. */
  serverDownload?: string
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
  return {
    url: value.url, anonKey: value.anonKey,
    ...(value.site ? { site: value.site } : {}), ...(value.relay ? { relay: value.relay } : {}), ...(value.google ? { google: true as const } : {}),
    ...(value.serverDownload ? { serverDownload: value.serverDownload } : {}),
  }
}

export function ownServer(): OwnServer | null {
  const host = globalThis as Host
  if (host.guguOwnServer !== undefined) return host.guguOwnServer
  if (host.Capacitor?.isNativePlatform?.()) return (host.guguOwnServer = parseOwnServer(host.localStorage?.getItem(PHONE_OWN_SERVER_KEY)))
  return typeof process === 'undefined' ? null : parseOwnServer(process.env?.[OWN_SERVER_ENV])
}
