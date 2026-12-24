// @@@own-server - the desktop keeps the typed server in the app's own data directory and runs everything belonging
// to it (accounts, caches, sessions, Gugu home) in a directory of its own, so two backends never share local state.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { causeCode, egress } from '@gugu/core/shared/egress'
import { OWN_SERVER_ENV, parseOwnServer, type OwnServer } from '@gugu/core/cloud/ownServer'
import {
  OWN_SERVER_CONNECT_CHANNEL, OWN_SERVER_CURRENT_CHANNEL, OWN_SERVER_LEAVE_CHANNEL, OWN_SERVER_PROBE_CHANNEL,
  faultOfNetworkError, type OwnServerProbe,
} from '../shared/own-server'
import { scheduleDesktopRelaunch } from './desktop-relaunch'
import { createLogger } from './lib/logger'

const PROBE_TIMEOUT_MS = 8_000
type Fetch = (url: string, init: { signal: AbortSignal; cache: 'no-store'; redirect: 'error' }) => Promise<Response>

export function serverUrl(input: string): string {
  const url = new URL(input)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('A server address is http or https')
  return url.origin
}

/** Asks the address for its public key; anything else it answers says why it cannot be used. */
export async function probeOwnServer(input: string, fetchImpl: Fetch): Promise<OwnServerProbe> {
  const url = serverUrl(input)
  const ask = (path: string) => fetchImpl(`${url}${path}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: 'no-store', redirect: 'error' })
  let response: Response
  try {
    response = await ask('/functions/v1/server-info')
  } catch (error) {
    // The egress keeps the runtime's own error, which names what failed, as the cause.
    const reason = `${String(error)} ${String((error as { cause?: unknown }).cause ?? '')} ${causeCode(error) ?? ''}`
    return { ok: false, fault: faultOfNetworkError(reason, url) }
  }
  if (response.status >= 500) return { ok: false, fault: 'broken' }
  const body = (await response.json().catch(() => null)) as { service?: unknown; anonKey?: unknown } | null
  if (response.ok && body?.service === 'gugu' && typeof body.anonKey === 'string' && body.anonKey) {
    return { ok: true, server: { url, anonKey: body.anonKey } }
  }
  // A Supabase project without the function is a Gugu that has not been upgraded, or not one at all. Auth answers
  // there either way, with 401 for the missing key.
  const auth = response.status === 404 ? await ask('/auth/v1/health').then(r => r.status, () => 0) : 0
  return { ok: false, fault: auth === 200 || auth === 401 ? 'old' : 'no-gugu' }
}

/**
 * Applies the saved server before anything reads the backend address. Returns the data directory this launch uses,
 * or undefined when the built-in server is in use.
 */
export function configureOwnServer(): string | undefined {
  const root = app.getPath('userData')
  const file = join(root, 'own-server.json')
  // A relaunch inherits the environment: remember the person's own GUGU_HOME so leaving restores it.
  const launchHome = process.env.GUGU_OWN_SERVER_LAUNCH_HOME ?? process.env.GUGU_HOME ?? ''
  delete process.env[OWN_SERVER_ENV]
  let server: OwnServer | null = null
  let directory: string | undefined
  if (existsSync(file)) {
    server = parseOwnServer(readFileSync(file, 'utf8'))!
    directory = join(root, 'own-server', createHash('sha256').update(server.url).digest('hex').slice(0, 16))
    mkdirSync(directory, { recursive: true })
    app.setPath('userData', directory)
    process.env[OWN_SERVER_ENV] = JSON.stringify(server)
    process.env.GUGU_OWN_SERVER_LAUNCH_HOME = launchHome
    process.env.GUGU_HOME = join(directory, 'gugu-home')
    // A tmux server keeps the environment it started with: each backend has its own.
    process.env.GUGU_TMUX_SOCKET_LABEL = `gugu-own-${basename(directory)}`
    delete process.env.GUGU_CLOUD_COMPUTER_URL
  }
  registerOwnServerIpc(server, file, () => {
    delete process.env[OWN_SERVER_ENV]
    delete process.env.GUGU_OWN_SERVER_LAUNCH_HOME
    if (server) delete process.env.GUGU_TMUX_SOCKET_LABEL
    if (launchHome) process.env.GUGU_HOME = launchHome
    else delete process.env.GUGU_HOME
    scheduleDesktopRelaunch(createLogger('own-server'))
  })
  return directory
}

function registerOwnServerIpc(current: OwnServer | null, file: string, relaunch: () => void): void {
  // Only the app's own page may ask: a web tab or a link can never set the server.
  const appOrigin = process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/'
  const fromApp = (event: IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(appOrigin)) {
      throw new Error('The server is chosen on the sign-in screen')
    }
  }
  const probe = (url: string) => probeOwnServer(url, (input, init) => egress.fetch(input, init))
  ipcMain.on(OWN_SERVER_CURRENT_CHANNEL, (event: IpcMainEvent) => { event.returnValue = current })
  ipcMain.handle(OWN_SERVER_PROBE_CHANNEL, (event, url: string) => { fromApp(event); return probe(url) })
  ipcMain.handle(OWN_SERVER_CONNECT_CHANNEL, async (event, url: string) => {
    fromApp(event)
    // Ask again here: the key saved is the one the server answered, never one a page supplied.
    const answer = await probe(url)
    if (answer.ok) {
      writeFileSync(file, JSON.stringify(answer.server), { mode: 0o600 })
      relaunch()
    }
    return answer
  })
  ipcMain.handle(OWN_SERVER_LEAVE_CHANNEL, event => {
    fromApp(event)
    rmSync(file, { force: true })
    relaunch()
  })
}
