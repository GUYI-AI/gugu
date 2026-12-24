// @@@own-server - the backend a person typed on the sign-in screen (a self-hosted installation). It replaces the
// backend this build was compiled with, and nothing may be sent to the compiled-in services while it is set.
// The desktop main process puts it in GUGU_OWN_SERVER for itself and its children; the renderer reads the copy the
// preload exposes. It is chosen once per process: changing it relaunches the app.
export interface OwnServer {
  url: string
  anonKey: string
}

export const OWN_SERVER_ENV = 'GUGU_OWN_SERVER'

export function parseOwnServer(text: string | null | undefined): OwnServer | null {
  if (!text) return null
  const value = JSON.parse(text) as Partial<OwnServer> | null
  if (!value || typeof value.url !== 'string' || typeof value.anonKey !== 'string' || !value.url || !value.anonKey) {
    throw new Error('The saved server is missing its address or key')
  }
  return { url: value.url, anonKey: value.anonKey }
}

export function ownServer(): OwnServer | null {
  const exposed = (globalThis as { guguOwnServer?: OwnServer | null }).guguOwnServer
  if (exposed !== undefined) return exposed
  return typeof process === 'undefined' ? null : parseOwnServer(process.env?.[OWN_SERVER_ENV])
}
