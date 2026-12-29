// @@@own-server - the desktop keeps the typed server in the app's own data directory and runs everything belonging
// to it (accounts, caches, sessions, Gugu home) in a directory of its own, so two backends never share local state.
// Moving to another server therefore signs nobody out (@@@kept-server): each keeps its sign-ins in its directory.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { app, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { causeCode, egress } from '@gugu/core/shared/egress'
import { OWN_SERVER_ENV, parseOwnServer, type OwnServer } from '@gugu/core/cloud/ownServer'
import { readServerAnswer } from '@gugu/core/cloud/optionalServices'
import {
  OWN_SERVER_CONNECT_CHANNEL, OWN_SERVER_CURRENT_CHANNEL, OWN_SERVER_LEAVE_CHANNEL, OWN_SERVER_LOOK_CHANNEL, OWN_SERVER_PROBE_CHANNEL,
  probeServer, type BroughtAlong, type OwnServerHost, type OwnServerProbe, type ProbeFetch,
} from '../shared/own-server'
import type { StoredLook } from '../shared/brand-storage'
import { edition } from '@gugu/edition/shared'
import { loadNativeControls } from './mac-sidebar-window-controls'
import { applyInstalledServer, applyMacServerHint, installedServerPath, type InstallerFailurePrompt } from './installed-server'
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

const ARRIVING_ENV = 'GUGU_ARRIVING_ACCOUNT'
let arriving: string | undefined
/** The account this app was started again on this server to show (@@@kept-server). Answered once. */
export function takeArrivingAccount(): string | null {
  const account = arriving ?? null
  arriving = undefined
  return account
}

/** A server this computer has run against (`server` null: the official one) and the directory its data is in. */
export type KeptServer = { server: OwnServer | null; directory: string }
/** Each typed server's directory says which server it is, for the others to list its accounts. */
const SERVER_RECORD = 'server.json'
let others: () => KeptServer[] = () => []
/** Every server this computer keeps data of, but the one in use. */
export const otherServers = (): KeptServer[] => others()

let move: (server: OwnServer | null, account: string) => void = () => { throw new Error('This process runs against one server') }
/** Starts the app again on `server`, to show `account` there. */
export const moveToServer = (server: OwnServer | null, account: string): void => move(server, account)

let mayLeave: () => Promise<boolean> = async () => true
/** Asked before the app moves to another server while running: false keeps it where it is (main.ts). */
export function setServerLeaveGate(gate: () => Promise<boolean>): void {
  mayLeave = gate
}

const directoryOf = (root: string, url: string) => dataPath(root, 'own-server', createHash('sha256').update(url).digest('hex').slice(0, 16))

function keptServers(root: string, current: OwnServer | null): KeptServer[] {
  const typed = dataPath(root, 'own-server')
  const kept: KeptServer[] = current ? [{ server: null, directory: root }] : []
  for (const name of existsSync(typed) ? readdirSync(typed) : []) {
    const record = dataPath(root, 'own-server', name, SERVER_RECORD)
    if (!existsSync(record)) continue
    try {
      const server = parseOwnServer(readFileSync(record, 'utf8'))!
      if (server.url !== current?.url) kept.push({ server, directory: directoryOf(root, server.url) })
    } catch (error) {
      // One record that does not read hides that server's rows, never the others.
      createLogger('own-server').error({ record, error: String(error) }, 'a kept server\'s record does not read')
    }
  }
  return kept
}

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
  arriving = process.env[ARRIVING_ENV]
  delete process.env[ARRIVING_ENV]
  delete process.env[OWN_SERVER_ENV]
  let server: OwnServer | null = null
  let directory: string | undefined
  if (existsSync(file)) {
    server = parseOwnServer(readFileSync(file, 'utf8'))!
    directory = directoryOf(root, server.url)
    mkdirSync(directory, { recursive: true })
    writeFileSync(dataPath(directory, SERVER_RECORD), JSON.stringify(server), { mode: 0o600 })
    app.setPath('userData', directory)
    process.env[OWN_SERVER_ENV] = JSON.stringify(server)
    process.env.GUGU_OWN_SERVER_LAUNCH_HOME = launchHome
    process.env.GUGU_HOME = dataPath(directory, 'gugu-home')
    // A tmux server keeps the environment it started with: each backend has its own.
    process.env.GUGU_TMUX_SOCKET_LABEL = `gugu-own-${basename(directory)}`
    delete process.env.GUGU_CLOUD_COMPUTER_URL
  }
  const lookFile = dataPath(root, 'own-server-look.json')
  const relaunch = ({ link, account }: { link?: string; account?: string }) => {
    void scheduleDesktopRelaunch(createLogger('own-server'), {
      [OWN_SERVER_ENV]: undefined, GUGU_OWN_SERVER_LAUNCH_HOME: undefined, GUGU_HOME: launchHome || undefined,
      ...(server ? { GUGU_TMUX_SOCKET_LABEL: undefined } : {}),
      [LINK_ENV]: link, [ARRIVING_ENV]: account,
    })
  }
  others = () => keptServers(root, server)
  move = (next, account) => {
    if (next) writeFileSync(file, JSON.stringify(next), { mode: 0o600 })
    else rmSync(file, { force: true })
    relaunch({ account })
  }
  const connect = registerOwnServerIpc(server, { file, lookFile }, takeLook(lookFile, server), relaunch)
  startOnInstalledServer = async () => {
    const path = installedServerPath(process.platform, process.env.LOCALAPPDATA, app.getPath('appData'))
    const saved = !!server || existsSync(file)
    const result = path ? await applyInstalledServer(path, saved, connect, askAfterInstallerFailure)
      : process.platform === 'darwin' ? await applyMacServerHint(dataPath(root, 'own-server', 'installer-seen'), saved,
        () => loadNativeControls()?.bundleServerDomain() ?? null, confirmInstalledServer, connect, askAfterInstallerFailure)
      : 'continue'
    if (result === 'quit') app.quit()
    return result !== 'continue'
  }
  return directory
}

async function confirmInstalledServer(origin: string) {
  const copy = hostCopy().installedServer
  const { response } = await dialog.showMessageBox({
    type: 'question', message: copy.question, detail: origin + '\n\n' + copy.check,
    buttons: [copy.connect, copy.skip], cancelId: 1, defaultId: 1,
  })
  return response === 0
}

const askAfterInstallerFailure: InstallerFailurePrompt = async invalid => {
  const copy = hostCopy().installedServer
  const { response } = await dialog.showMessageBox({
    type: 'error', message: invalid ? copy.invalid : copy.unavailable,
    buttons: [copy.retry, copy.defaultOnce, copy.quit], cancelId: 2, defaultId: 0,
  })
  if (response === 0) return 'retry'
  return response === 1 ? 'continue' : 'quit'
}

// Bound when the desktop chooses its data root, used after installing egress and before starting the sign-in page.
export let startOnInstalledServer: () => Promise<boolean>

/** What the connect that led to this launch brought along. Read once: later launches have what the page stored. */
function takeLook(lookFile: string, server: OwnServer | null): BroughtAlong | undefined {
  if (!existsSync(lookFile)) return undefined
  const text = readFileSync(lookFile, 'utf8')
  // Gone before it is parsed: a damaged file must not stop every later launch.
  rmSync(lookFile)
  const saved = JSON.parse(text) as BroughtAlong
  return saved.url === server?.url ? saved : undefined
}

function registerOwnServerIpc(
  current: OwnServer | null, { file, lookFile }: { file: string; lookFile: string }, brought: BroughtAlong | undefined,
  relaunch: (handover: { link?: string }) => void,
): OwnServerHost['connect'] {
  // Only the app's own page may ask: a web tab or a link can never set the server.
  const appOrigin = process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/'
  const fromApp = (event: IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(appOrigin)) {
      throw new Error('The server is chosen on the sign-in screen')
    }
  }
  const probe = (url: string) => probeOwnServer(url, (input, init) => egress.fetch(input, init))
  ipcMain.on(OWN_SERVER_CURRENT_CHANNEL, (event: IpcMainEvent) => { event.returnValue = current })
  // The first page to ask gets it; every window of this launch shares the storage it goes into.
  let handed = brought
  ipcMain.on(OWN_SERVER_LOOK_CHANNEL, (event: IpcMainEvent) => { event.returnValue = handed ?? null; handed = undefined })
  ipcMain.handle(OWN_SERVER_PROBE_CHANNEL, (event, url: string) => { fromApp(event); return probe(url) })
  // Both the login page and the installer get the key directly from the server.
  const connect: OwnServerHost['connect'] = async (url, link, look) => {
    const answer = await probe(url)
    if (answer.ok) {
      if (!await mayLeave()) return { ok: false, fault: 'kept' } satisfies OwnServerProbe
      // Without it the first page there draws as for an unanswered server, which the page's own read then corrects.
      const theirs = await readServerAnswer(answer.server, (input, init) => egress.fetch(input, init))
        .catch((error: unknown) => { createLogger('own-server').warn({ error: String(error) }, 'capabilities not read before the move'); return undefined })
      writeFileSync(file, JSON.stringify(answer.server), { mode: 0o600 })
      if (look || theirs) writeFileSync(lookFile, JSON.stringify({ url: answer.server.url, look, answer: theirs } satisfies BroughtAlong), { mode: 0o600 })
      else rmSync(lookFile, { force: true })
      relaunch({ link })
    }
    return answer
  }
  ipcMain.handle(OWN_SERVER_CONNECT_CHANNEL, async (event, url: string, link?: string, look?: StoredLook) => {
    fromApp(event)
    if (link !== undefined && !edition.isAccountLink(link)) throw new Error('Only an account link goes along to another server')
    return connect(url, link, look)
  })
  ipcMain.handle(OWN_SERVER_LEAVE_CHANNEL, async event => {
    fromApp(event)
    if (!await mayLeave()) return
    rmSync(file, { force: true })
    relaunch({})
  })
  return connect
}
