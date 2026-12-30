// The signed-in account's IPC: the custom model key, the human auth session the renderer pushes, and this device's
// runtime nudges and self snapshot.
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { DeviceRuntimeHost, writeHumanAuthSession } from '@gugu/core'
import { CUSTOM_MODEL_KEY_CHANNEL } from '@gugu/session-core/models/custom-model'
import { isNativeAccountSender } from './account-closure/ipc'
import { ClosureFailure } from './account-closure/receipts'
import type { createDesktopFileAccess } from './desktopFileAccess'
import { createLogger } from './lib/logger'
import { collectSessionFeedback } from './lib/feedback-bundle'
import { loadCustomModels } from './sessionpage/host-api/platform-models'
import { SESSION_FEEDBACK_CHANNEL, type FeedbackContext } from '../shared/feedback-attachments'
import { createPageSignIns, type PageSignIns } from './account-process/page-sign-ins'
import { moveToServer, otherServers, takeArrivingAccount } from './own-server-host'
import { ownServer } from '@gugu/core/cloud/ownServer'
import type { ListedPageSignIn } from '../shared/account-process-mode'

/** What the handlers use from main.ts. Sign-in and window state change after registration: those are read at call time. */
interface AccountSessionIpcDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null; deviceRuntimeHost: DeviceRuntimeHost | null }>
  accountId: () => string | null
  humanAuthSessionIpc: {
    write(mirror: Parameters<typeof writeHumanAuthSession>[0]): Promise<unknown>
    clear(reason: unknown): Promise<unknown>
  }
  /** Accounts run in their own processes (account-process-host.ts): a sign-out is decided here first (`account-sign-out:commit`). */
  accountProcesses: { leave(next: null): Promise<void> } | null
  /** Stops the Claude terminals of the account on screen before it is left; false when that did not work (the person is told). */
  terminalsStopped: () => Promise<boolean>
  /** The same for an account that is left either way: a few seconds at most, and nothing is asked or said. */
  terminalsGivenTimeToStop: () => Promise<void>
  /** Whether another account may be taken over the one on screen: asked when tasks are running. */
  mayLeaveAccount: (reviewed?: unknown) => Promise<boolean>
  /** With accounts in their own processes: every signed-in account's page sign-in, kept for a switch. */
  pageSignIns: PageSignIns | null
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'forgetAccount'>
  getLocalDeviceSelfSnapshot: () => Promise<unknown>
  /** An account's own process (no window of its own): it answers its window over the local link. */
  serverMode: boolean
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
}

export function registerAccountSessionIpcHandlers(deps: AccountSessionIpcDeps): void {
  // @@@own-window-channels - Answered by the process that holds the account's sessions, and only to this computer's own
  // window (machine-shell-channels.ts OWN_WINDOW_CHANNELS): here the page's main frame; in an account's process the
  // window's local link, as every other caller is refused before it gets here (device-session-host.ts). Browser
  // connections never reach either.
  const { handleShellChannel } = deps
  // The accounts of the server in use and of every other one kept here, each saying its server.
  const listAccounts = (): ListedPageSignIn[] => {
    const on = (url: string | undefined, rows: ListedPageSignIn[]) => url ? rows.map(row => ({ ...row, server: url })) : rows
    return [
      ...on(ownServer()?.url, deps.pageSignIns?.list() ?? []),
      ...(deps.pageSignIns ? otherServers().flatMap(({ server, directory }) => on(server?.url, createPageSignIns(directory).list())) : []),
    ]
  }
  const fromOwnWindow = (event: IpcMainInvokeEvent) => deps.serverMode || isNativeAccountSender(event, deps.state.mainWindow)
  handleShellChannel(CUSTOM_MODEL_KEY_CHANNEL, async (event, connectionId: unknown) => {
    if (!fromOwnWindow(event) || typeof connectionId !== 'string') throw new Error('A model key is shown only in this computer’s own window')
    return (await loadCustomModels()).readCustomModelKey(connectionId)
  })
  handleShellChannel(SESSION_FEEDBACK_CHANNEL, (event, context: FeedbackContext) => {
    if (!fromOwnWindow(event)) throw new Error('A session is reported only from this computer’s own window')
    return collectSessionFeedback(context ?? {})
  })
  type SessionMirror = Parameters<typeof writeHumanAuthSession>[0]
  const keep = (mirror: SessionMirror) => deps.pageSignIns?.keep({ accountId: mirror.user_id, email: mirror.email ?? null, accessToken: mirror.access_token, refreshToken: mirror.refresh_token })
  ipcMain.handle('human-auth-session:write', async (event, session: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    const mirror = session as SessionMirror
    const written = await deps.humanAuthSessionIpc.write(mirror)
    // Kept for a switch back to this account (page-sign-ins.ts), each renewal too: after the write, so only a sign-in
    // the window took is kept.
    keep(mirror)
    return written
  })
  // Signing out, or the session lost: the account leaves (account processes: recorded, its process stops), the mirror goes.
  const clear = async (reason: unknown) => {
    const leaving = deps.accountId()
    // The sign-in is lost whether or not its terminals stop.
    if (reason === 'lost' && deps.accountProcesses) await deps.terminalsGivenTimeToStop()
    const cleared = await deps.humanAuthSessionIpc.clear(reason)
    // Signed out: the account leaves this computer. Lost: its row stays, to be signed in again.
    if (leaving) deps.pageSignIns?.[reason === 'lost' ? 'lost' : 'forget'](leaving)
    // Signed out: the chat files this account read here no longer open offline (the bytes stay a cache like any other).
    if (reason === 'signed-out' && leaving) await deps.desktopFiles.forgetAccount(leaving).catch((error: unknown) => createLogger('files/file-revisions').warn({ error: String(error) }, 'File records not forgotten at sign-out'))
    return cleared
  }
  ipcMain.handle('human-auth-session:clear', async (event, reason: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    return clear(reason)
  })
  // The window's sign-out decided here, for the account it names, before the window says anything. The decision is the
  // account's sign-out recorded (its leave): failing that keeps the account, and the window with it. After it, the window's
  // sign-in and its mirror go (the clear, whose own leave has nothing left to do); one not gone is cleanup still owed —
  // answered as such (the window clears it again), never as a sign-out that did not happen.
  ipcMain.handle('account-sign-out:commit', async (event, ownerId: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof ownerId !== 'string' || ownerId !== deps.accountId()) throw new Error('The account signing out is not the one signed in here')
    if (!await deps.terminalsStopped()) throw new Error('A Claude terminal of this account is still running')
    await deps.accountProcesses!.leave(null)
    return clear('signed-out').then(() => ({ cleanupFailed: null }), (error: unknown) => {
      createLogger('auth/sign-out').error({ error: String(error) }, 'Signed out; the window\'s sign-in mirror is still to be removed')
      return { cleanupFailed: String(error) }
    })
  })
  // The accounts signed in here, and one's page sign-in for a switch to it (sessionCoordinator.switchAccount).
  ipcMain.handle('page-sign-ins:list', async (event) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    return listAccounts()
  })
  // An account on another server: the app starts again there to show it (@@@kept-server). Nobody is signed out.
  ipcMain.handle('page-sign-ins:move', async (event, accountId: unknown, url: unknown, reviewed?: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    const target = otherServers().find(kept => (kept.server?.url ?? null) === url)
    if (!target || typeof accountId !== 'string' || !createPageSignIns(target.directory).list().some(row => row.accountId === accountId)) {
      throw new Error('That account is not kept on that server here')
    }
    if (await deps.mayLeaveAccount(reviewed)) moveToServer(target.server, accountId)
  })
  ipcMain.on('page-sign-ins:arriving', (event) => {
    event.returnValue = isNativeAccountSender(event, deps.state.mainWindow) ? takeArrivingAccount() : null
  })
  // The page says what the account it shows is: the switcher's row for it while another is shown.
  ipcMain.handle('page-sign-ins:describe', async (event, accountId: unknown, space: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account to describe is not given')
    deps.pageSignIns?.describe(accountId, space)
  })
  // The page renewed the sign-in of an account it does not show.
  ipcMain.handle('page-sign-ins:renewed', async (event, accountId: unknown, tokens: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    const { access_token, refresh_token } = (tokens ?? {}) as { access_token?: unknown; refresh_token?: unknown }
    if (typeof accountId !== 'string' || typeof access_token !== 'string' || typeof refresh_token !== 'string') throw new Error('Which account was renewed, and its tokens, are not given')
    deps.pageSignIns?.renewed(accountId, { accessToken: access_token, refreshToken: refresh_token })
  })
  // The person removes a kept account from this computer (its row in the switcher).
  ipcMain.handle('page-sign-ins:forget', async (event, accountId: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account to forget is not given')
    deps.pageSignIns?.forget(accountId)
  })
  // A switch found the account's sign-in no longer taken.
  ipcMain.handle('page-sign-ins:lost', async (event, accountId: unknown, disabled: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account lost its sign-in is not given')
    deps.pageSignIns?.lost(accountId, disabled === true)
  })
  ipcMain.handle('page-sign-ins:open', async (event, accountId: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account to open is not given')
    const signIn = deps.pageSignIns?.open(accountId)
    return signIn ? { access_token: signIn.accessToken, refresh_token: signIn.refreshToken } : null
  })
  // Every way another account is taken over the one shown asks here first (sessionCoordinator.acceptInteractiveSession).
  // Not left: the sign-in just made is kept, so the switcher has it for later.
  ipcMain.handle('page-sign-ins:leave', async (event, next: unknown, reviewed?: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (await deps.mayLeaveAccount(reviewed)) return true
    keep(next as SessionMirror)
    return false
  })
  // @@@local-device-self - The renderer should not ask the cloud whether its own machine
  ipcMain.handle('device:get-self-snapshot', () => deps.getLocalDeviceSelfSnapshot())
}
