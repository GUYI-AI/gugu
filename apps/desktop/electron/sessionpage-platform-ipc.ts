import { clipboard, ClipboardItem, dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from 'electron'
import type { RuntimeAuth, RuntimeAuthProvider } from '@gugu/core'
import { SESSIONPAGE_PLATFORM_RETRY_CHANNEL } from '../src/session/shared/core/agents/platform-model'
import { SESSION_TITLE_MODELS_CHANNEL } from '../src/session/shared/core/sessions/session-title-namer'
import { setAccountAccessTokenSource } from './account-access-token'
import { dialogWindowFor } from './foundation/main-window'
import type { createDesktopFileAccess } from './desktopFileAccess'
import { requiredIpcString, requiredSessionpageLeg } from './ipc-args'
import { listPlatformModels } from './model-access'
import { makeIdentityClient } from './supabase'
import type { VersionedSettingsTableClient } from '@gugu/core/cloud/userSettings'
import { setAccountAccessTokenReader, setAccountFileResolver } from './sessionpage/host-api/session-state'
import { SESSIONPAGE_PLATFORM_CATALOG_CHANNEL } from './sessionpage/sessionpage-platform-catalog'
import { sessionpageSelectionCatalog } from './sessionpage/sessionpage-platform-hooks'
import { clearPlatformIssueBackoff } from './sessionpage/sessionpage-platform-model'

// Channels main.ts registers at load time, moved out of main.ts unchanged. main.ts calls each function at the place
// the registrations used to be, so the registration order is the same.

/** What the session-page platform model channels use from main.ts. */
interface SessionpagePlatformIpcDeps {
  /** main.ts's wrapper around `ipcMain.handle` that also serves the channel to other computers' device sessions. */
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
  desktopAuthProvider: () => RuntimeAuthProvider
  readAuth: () => Promise<RuntimeAuth | null>
  /** The signed-in account, synchronously: which sessions this computer lists and opens (session-owner.ts). */
  accountId: () => string | null
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'resolveAccount' | 'uploadKept' | 'publish' | 'forgetFile'>
}

/**
 * The session page's platform model catalog, the session-title model list and the platform retry, plus the account
 * token and file sources the session page's Apps read (set between the first two registrations, as before).
 */
export function registerSessionpagePlatformIpcHandlers(deps: SessionpagePlatformIpcDeps): void {
  const { handleShellChannel, desktopAuthProvider, readAuth, accountId, desktopFiles } = deps
  // @@@2503 会话页 composer 的「咕咕提供的模型」分组。走通用 electronAPI.invoke(会话页渲染层与咕咕
  // 共用同一座桥),按将要启动的 provider 过滤,顺带回该会话的预选默认值。
  handleShellChannel(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, async (_event, input: unknown) => {
    const row = (input ?? {}) as { providerId?: unknown; surface?: unknown; sessionId?: unknown }
    // The composer can ask for its first catalog before the device-runtime bootstrap reaches
    // startDeviceRuntimeWhenRendererReady. Lazily create the same renderer-backed auth provider
    // here so an early request cannot be cached as an empty catalog until the user changes agents.
    const catalogAuthProvider = desktopAuthProvider()
    return sessionpageSelectionCatalog({
      authProvider: catalogAuthProvider,
      providerId: requiredIpcString(row.providerId, 'providerId'),
      surface: requiredSessionpageLeg(row.surface),
      sessionId: typeof row.sessionId === 'string' ? row.sessionId : null,
      env: process.env,
    })
  })

  // 会话页一侧(App 文件、App 发消息)的账号令牌来源:与上面那个平台模型目录同一个 provider,❌ 不另造一条问法。
  // 主进程一侧(服务权限读策略)用同一个读法,同一刻接上。
  const readAccountAccessToken = async () => (await readAuth())?.accessToken ?? null
  setAccountAccessTokenReader(readAccountAccessToken, token => makeIdentityClient(token) as unknown as VersionedSettingsTableClient, accountId)
  setAccountAccessTokenSource(readAccountAccessToken)
  setAccountFileResolver(desktopFiles.resolveAccount, desktopFiles.publish, (itemId) => desktopFiles.forgetFile(itemId), desktopFiles.uploadKept)

  // #7337 设置页「用模型给会话起名」的候选:这个账号能在 Chat Completions 上用的在售平台模型(起名走的就是这条协议)。
  ipcMain.handle(SESSION_TITLE_MODELS_CHANNEL, async () => {
    const models = await listPlatformModels(desktopAuthProvider())
    return models
      .filter((model) => model.enabled && !model.hidden && model.protocols.includes('openai-chat-completions'))
      .map((model) => ({ id: model.id, displayName: model.displayName, requiresMembership: model.requiresMembership }))
  })

  // #7103 人点的重试:这条会话下一次签咕咕额度真去问一次(自动唤醒照旧被取票退避挡着)。
  handleShellChannel(SESSIONPAGE_PLATFORM_RETRY_CHANNEL, (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('session id is required for a platform retry')
    clearPlatformIssueBackoff(sessionId.trim())
  })
}

/** What the clipboard and notification channels use from main.ts. */
interface ClipboardNotificationIpcDeps {
  showAppNotification: (params: unknown) => Promise<unknown>
}

/** Writing text to the clipboard and showing a system notification. */
export function registerClipboardNotificationIpcHandlers(deps: ClipboardNotificationIpcDeps): void {
  const { showAppNotification } = deps
  // @@@electron44-clipboard (#4394) — electron 44 起 clipboard.writeText 返回 Promise。
  // 必须 await 再 return true:否则 renderer 那句 await 会在剪贴板真正写好之前就拿到「成功」。
  ipcMain.handle('clipboard:write-text', async (_event, value: unknown) => {
    await clipboard.writeText(typeof value === 'string' ? value : String(value ?? ''))
    return true
  })
  // A picture is written here, not with the page's navigator.clipboard: that refuses whenever the calling document is not
  // focused, and the image viewer's own window draws a document of the main window's script.
  ipcMain.handle('clipboard:write-image', async (_event, png: unknown) => {
    if (!(png instanceof Uint8Array)) throw new Error('clipboard:write-image takes the PNG bytes')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
    return true
  })
  ipcMain.handle('notifications:show', (_event, params: unknown) => showAppNotification(params))
}

/** What the file and folder pickers use from main.ts. */
interface DialogIpcDeps {
  /** Getter: main.ts's `let mainWindow`, created and replaced after registration. */
  mainWindow: () => BrowserWindow | null
}

/** The open-file and open-folder pickers, on the window the person asked from (dialogWindowFor) when there is one. */
export function registerDialogIpcHandlers(deps: DialogIpcDeps): void {
  ipcMain.handle('dialog:select-file', async () => {
    const options: OpenDialogOptions = { properties: ['openFile'] }
    const parent = dialogWindowFor(deps.mainWindow())
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })
  ipcMain.handle('dialog:select-directory', async () => {
    const options: OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const parent = dialogWindowFor(deps.mainWindow())
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })
}
