// @@@own-server - the desktop keeps the typed server in the app's own data directory and runs everything belonging
// to it (accounts, caches, sessions, Gugu home) in a directory of its own, so two backends never share local state.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { app, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { causeCode, egress } from '@gugu/core/shared/egress'
import { OWN_SERVER_ENV, parseOwnServer, type OwnServer } from '@gugu/core/cloud/ownServer'
import {
  OWN_SERVER_CONNECT_CHANNEL, OWN_SERVER_CURRENT_CHANNEL, OWN_SERVER_LEAVE_CHANNEL, OWN_SERVER_PROBE_CHANNEL,
  probeServer, type ProbeFetch,
} from '../shared/own-server'
import { edition } from '@gugu/edition/shared'
import { applyInstalledServer, installedServerPath } from './installed-server'
import { hostCopy } from './host-locale-store'
import { scheduleDesktopRelaunch } from './desktop-relaunch'
import { createLogger } from './lib/logger'
import { dataPath } from '@gugu/core/local/state/localData'

/** The egress keeps the runtime's own error, which names what failed, as the cause. */
export const probeOwnServer = (input: string, fetchImpl: ProbeFetch) => probeServer(input, fetchImpl, causeCode)

const LINK_ENV = 'GUGU_OWN_SERVER_LINK'
let handedOver: string | undefined
/** The link this app was started again with on this server. It was never an argument, which other users could read. */
export const linkHandedOver = () => handedOver

/**
 * Applies the saved server before anything reads the backend address. Returns the data directory this launch uses,
 * or undefined when the built-in server is in use.
 */
export function configureOwnServer(): string | undefined {
  const root = app.getPath('userData')
  const file = dataPath(root, 'own-server.json')
  // A relaunch inherits the environment: remember the person's own GUGU_HOME so leaving restores it.
  const launchHome = process.env.GUGU_OWN_SERVER_LAUNCH_HOME ?? process.env.GUGU_HOME ?? ''
  // Before any child process starts: none gets the link.
  handedOver = process.env[LINK_ENV]
  delete process.env[LINK_ENV]
  delete process.env[OWN_SERVER_ENV]
  let server: OwnServer | null = null
  let directory: string | undefined
  if (existsSync(file)) {
    server = parseOwnServer(readFileSync(file, 'utf8'))!
    directory = dataPath(root, 'own-server', createHash('sha256').update(server.url).digest('hex').slice(0, 16))
    mkdirSync(directory, { recursive: true })
    app.setPath('userData', directory)
    process.env[OWN_SERVER_ENV] = JSON.stringify(server)
    process.env.GUGU_OWN_SERVER_LAUNCH_HOME = launchHome
    process.env.GUGU_HOME = dataPath(directory, 'gugu-home')
    // A tmux server keeps the environment it started with: each backend has its own.
    process.env.GUGU_TMUX_SOCKET_LABEL = `gugu-own-${basename(directory)}`
    delete process.env.GUGU_CLOUD_COMPUTER_URL
  }
  const relaunch = (link?: string) => {
    void scheduleDesktopRelaunch(createLogger('own-server'), {
      [OWN_SERVER_ENV]: undefined, GUGU_OWN_SERVER_LAUNCH_HOME: undefined, GUGU_HOME: launchHome || undefined,
      ...(server ? { GUGU_TMUX_SOCKET_LABEL: undefined } : {}),
      [LINK_ENV]: link,
    })
  }
  const connect = async (url: string, link?: string) => {
    // Only the server can supply the key, whether the address came from login or the installer.
    const answer = await probe(url)
    if (answer.ok) {
      writeFileSync(file, JSON.stringify(answer.server), { mode: 0o600 })
      relaunch(link)
    }
    return answer
  }
  registerOwnServerIpc(server, file, relaunch, connect)
  startOnInstalledServer = async () => {
    const path = installedServerPath(process.platform, process.env.LOCALAPPDATA, app.getPath('appData'))
    if (!path) return false
    const result = await applyInstalledServer(path, !!server || existsSync(file), connect, async invalid => {
      const copy = hostCopy().installedServer
      const { response } = await dialog.showMessageBox({
        type: 'error', message: invalid ? copy.invalid : copy.unavailable,
        buttons: [copy.retry, copy.quit], cancelId: 1, defaultId: 0,
      })
      return response === 0
    })
    if (result === 'quit') app.quit()
    return result !== 'continue'
  }
  return directory
}

// Bound when the desktop chooses its data root, used after installing egress and before starting the sign-in page.
export let startOnInstalledServer: () => Promise<boolean>
const probe = (url: string) => probeOwnServer(url, (input, init) => egress.fetch(input, init))

function registerOwnServerIpc(current: OwnServer | null, file: string, relaunch: (link?: string) => void,
  connect: (url: string, link?: string) => ReturnType<typeof probe>): void {
  // Only the app's own page may ask: a web tab or a link can never set the server.
  const appOrigin = process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/'
  const fromApp = (event: IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(appOrigin)) {
      throw new Error('The server is chosen on the sign-in screen')
    }
  }
  ipcMain.on(OWN_SERVER_CURRENT_CHANNEL, (event: IpcMainEvent) => { event.returnValue = current })
  ipcMain.handle(OWN_SERVER_PROBE_CHANNEL, (event, url: string) => { fromApp(event); return probe(url) })
  ipcMain.handle(OWN_SERVER_CONNECT_CHANNEL, async (event, url: string, link?: string) => {
    fromApp(event)
    if (link !== undefined && !edition.isAccountLink(link)) throw new Error('Only an account link goes along to another server')
    return connect(url, link)
  })
  ipcMain.handle(OWN_SERVER_LEAVE_CHANNEL, event => {
    fromApp(event)
    rmSync(file, { force: true })
    relaunch()
  })
}
