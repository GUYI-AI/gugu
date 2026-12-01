// The signed-in account's IPC: the custom model key, account identity migration, the human auth session the renderer
// pushes, and this device's runtime nudges and self snapshot.
import { ipcMain, type BrowserWindow } from 'electron'
import type { DeviceRuntimeHost, writeHumanAuthSession } from '@gugu/core'
import { CUSTOM_MODEL_KEY_CHANNEL } from '@gugu/session-core/models/custom-model'
import { isNativeAccountSender } from './account-closure/ipc'
import { ClosureFailure } from './account-closure/receipts'
import type { IdentityMigrationPause } from './account-identity-migration-pause'
import type { createDesktopFileAccess } from './desktopFileAccess'
import { createLogger } from './lib/logger'
import { loadCustomModels } from './sessionpage/host-api/platform-models'

/** What the handlers use from main.ts. Sign-in and window state change after registration: those are read at call time. */
interface AccountSessionIpcDeps {
  /** main.ts `let mainWindow`, created later. */
  mainWindow: () => BrowserWindow | null
  /** main.ts `let mainRendererDocument`, bumped on each main-frame navigation. */
  mainRendererDocument: () => number
  identityMigrationPause: IdentityMigrationPause
  humanAuthUserId: () => string | null
  humanAuthSessionIpc: {
    write(mirror: Parameters<typeof writeHumanAuthSession>[0]): Promise<unknown>
    clear(reason: unknown): Promise<unknown>
  }
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'forgetAccount'>
  /** main.ts `let deviceRuntimeHost`, created later. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  getLocalDeviceSelfSnapshot: () => Promise<unknown>
}

export function registerAccountSessionIpcHandlers(deps: AccountSessionIpcDeps): void {
  // A model key in plain text goes only to this computer's own window: device and browser connections never reach ipcMain.
  ipcMain.handle(CUSTOM_MODEL_KEY_CHANNEL, async (event, connectionId: unknown) => {
    if (!isNativeAccountSender(event, deps.mainWindow()) || typeof connectionId !== 'string') throw new Error('A model key is shown only in this computer’s own window')
    return (await loadCustomModels()).readCustomModelKey(connectionId)
  })
  ipcMain.handle('account-identity-migration:prepare', async (event, ownerId: unknown) => {
    if (!isNativeAccountSender(event, deps.mainWindow()) || typeof ownerId !== 'string') {
      throw new Error('Account identity migration owner changed')
    }
    await deps.identityMigrationPause.prepare(ownerId, deps.mainRendererDocument())
  })
  ipcMain.handle('account-identity-migration:finish', async (event, ownerId: unknown) => {
    if (!isNativeAccountSender(event, deps.mainWindow()) || typeof ownerId !== 'string') return
    await deps.identityMigrationPause.finish(ownerId)
  })
  ipcMain.handle('human-auth-session:write', async (event, session: unknown) => {
    if (!isNativeAccountSender(event, deps.mainWindow())) throw new ClosureFailure('wrong_local_owner')
    const document = deps.mainRendererDocument()
    const written = await deps.humanAuthSessionIpc.write(session as Parameters<typeof writeHumanAuthSession>[0])
    await deps.identityMigrationPause.reconnected(deps.humanAuthUserId(), document)
    return written
  })
  ipcMain.handle('human-auth-session:clear', async (event, reason: unknown) => {
    if (!isNativeAccountSender(event, deps.mainWindow())) throw new ClosureFailure('wrong_local_owner')
    const leaving = deps.humanAuthUserId()
    const cleared = await deps.humanAuthSessionIpc.clear(reason)
    // Signed out: the chat files this account read here no longer open offline (the bytes stay a cache like any other).
    if (reason === 'signed-out' && leaving) await deps.desktopFiles.forgetAccount(leaving).catch((error: unknown) => createLogger('files/file-versions').warn({ error: String(error) }, 'File versions not forgotten at sign-out'))
    return cleared
  })
  // #5906 —— 渲染层刚把一条设备命令放回了 pending(失败条的「重试」)。那是 UPDATE,库那侧的 `command_created`
  // 广播只挂在 INSERT 上 ⇒ 没有任何事件会叫醒宿主;由发起方在这里说一声。
  ipcMain.on('device-runtime:commands-changed', () => {
    deps.deviceRuntimeHost()?.notifyCommandsChanged()
  })
  // 渲染层刚建 / 改 / 删了定时任务。agent_scheduled_tasks 上没有任何事件,宿主只在兜底周期(wake 订着时 5 分钟)重读 ⇒ 由发起方说一声。
  ipcMain.on('device-runtime:scheduled-tasks-changed', () => {
    deps.deviceRuntimeHost()?.notifyScheduledTasksChanged()
  })
  // @@@local-device-self - The renderer should not ask the cloud whether its own machine
  ipcMain.handle('device:get-self-snapshot', () => deps.getLocalDeviceSelfSnapshot())
}
