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
import { readPageSpace, type PageSignIns } from './page-sign-ins'

/** What the handlers use from main.ts. Sign-in and window state change after registration: those are read at call time. */
interface AccountSessionIpcDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null; deviceRuntimeHost: DeviceRuntimeHost | null }>
  accountId: () => string | null
  humanAuthSessionIpc: {
    write(mirror: Parameters<typeof writeHumanAuthSession>[0]): Promise<unknown>
    clear(reason: unknown): Promise<unknown>
  }
  /** Every signed-in account's page sign-in, kept for a switch; null in a server, which has no page. */
  pageSignIns: PageSignIns | null
  /** Whether the account shown may be left: asks the person when tasks are running, which the restart interrupts. */
  mayLeaveAccount: () => Promise<boolean>
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'forgetAccount'>
  getLocalDeviceSelfSnapshot: () => Promise<unknown>
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
}

export function registerAccountSessionIpcHandlers(deps: AccountSessionIpcDeps): void {
  // @@@own-window-channels - Answered only to this computer's own window (machine-shell-channels.ts OWN_WINDOW_CHANNELS):
  // the page's main frame. Another computer is refused before it gets here (device-session-host.ts), and browser
  // connections never reach either.
  const { handleShellChannel } = deps
  const fromOwnWindow = (event: IpcMainInvokeEvent) => isNativeAccountSender(event, deps.state.mainWindow)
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
  // Signing out, or the session lost: the account leaves, the mirror goes.
  ipcMain.handle('human-auth-session:clear', async (event, reason: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    const leaving = deps.accountId()
    const cleared = await deps.humanAuthSessionIpc.clear(reason)
    // Signed out or lost: no switch brings it back.
    if (leaving) deps.pageSignIns?.forget(leaving)
    // Signed out: the chat files this account read here no longer open offline (the bytes stay a cache like any other).
    if (reason === 'signed-out' && leaving) await deps.desktopFiles.forgetAccount(leaving).catch((error: unknown) => createLogger('files/file-revisions').warn({ error: String(error) }, 'File records not forgotten at sign-out'))
    return cleared
  })
  // The accounts signed in here, and one's page sign-in for a switch to it (sessionCoordinator.switchAccount).
  ipcMain.handle('page-sign-ins:list', async (event) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    return deps.pageSignIns?.list() ?? []
  })
  // The page says what the account it shows is: the switcher's row for it while another is shown.
  ipcMain.handle('page-sign-ins:describe', async (event, accountId: unknown, space: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account to describe is not given')
    deps.pageSignIns?.describe(accountId, readPageSpace(space))
  })
  ipcMain.handle('page-sign-ins:open', async (event, accountId: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (typeof accountId !== 'string') throw new Error('Which account to open is not given')
    const signIn = deps.pageSignIns?.open(accountId)
    return signIn ? { access_token: signIn.accessToken, refresh_token: signIn.refreshToken } : null
  })
  // Every way another account is taken over the one shown asks here first (sessionCoordinator.acceptInteractiveSession).
  // Not left: the sign-in just made is kept, so the switcher has it for later.
  ipcMain.handle('page-sign-ins:leave', async (event, next: unknown) => {
    if (!isNativeAccountSender(event, deps.state.mainWindow)) throw new ClosureFailure('wrong_local_owner')
    if (await deps.mayLeaveAccount()) return true
    keep(next as SessionMirror)
    return false
  })
  // 渲染层刚建 / 改 / 删了定时任务。agent_scheduled_tasks 上没有任何事件,宿主只在兜底周期(wake 订着时 5 分钟)重读 ⇒ 由发起方说一声。
  ipcMain.on('device-runtime:scheduled-tasks-changed', () => {
    deps.state.deviceRuntimeHost?.notifyScheduledTasksChanged()
  })
  // @@@local-device-self - The renderer should not ask the cloud whether its own machine
  ipcMain.handle('device:get-self-snapshot', () => deps.getLocalDeviceSelfSnapshot())
}
