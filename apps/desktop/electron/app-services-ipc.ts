import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import { egress } from '@gugu/core/shared/egress'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { RENDERER_LOG_CHANNEL, type createLogger } from './lib/logger'
import type { createRendererLogForwarder } from './local-renderer-diagnostics'
import type { collectFeedbackAttachments } from './lib/feedback-bundle'
import type { FeedbackContext, SessionFeedbackReading } from '../shared/feedback-attachments'
import type { UpdateChecks } from './update-check'
import type { OpenedLinkMailbox } from './opened-link-mailbox'
import { googleAuthorizationUrl, googleIdentityLinkUrl } from '../shared/google-authorization-url'
import { isOAuthAttemptRedirect } from '../shared/oauth-attempt'
import { changelogUrl } from './updateFeeds'

/**
 * What the app-services channels read from main.ts. Each getter is read when a channel is invoked, never at
 * registration: `mainWindow` is reassigned, and the updater objects are declared further down main.ts.
 * The feedback collector comes from main.ts's import to preserve its load order.
 */
interface AppServicesIpcDeps {
  mainWindow: () => BrowserWindow | null
  collectFeedbackAttachments: typeof collectFeedbackAttachments
  forwardRendererLog: ReturnType<typeof createRendererLogForwarder>
  updateChecks: () => Pick<UpdateChecks<unknown>, 'check'>
  updaterState: () => { readonly current: unknown }
  downloadUpdate: () => void
  installUpdate: () => Promise<void>
  updaterLogger: () => ReturnType<typeof createLogger>
}

/** Renderer log, feedback bundle and update channels of the main window. */
export function registerAppServicesIpcHandlers(deps: AppServicesIpcDeps): void {
  ipcMain.handle(RENDERER_LOG_CHANNEL, (event, payload: unknown) => deps.forwardRendererLog(event.sender, payload, Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame))

  // What a feedback report carries, gathered before its form draws (lib/feedback-bundle.ts). Uploaded only on submit.
  ipcMain.handle('feedback:collect', (event, context: FeedbackContext, session: SessionFeedbackReading) => {
    // The bundle carries session transcripts: only the main window's own page may ask, not an App's webview or a subframe.
    if (event.sender !== deps.mainWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Feedback attachments are only collected for the main window')
    return deps.collectFeedbackAttachments(event.sender, context ?? {}, session)
  })

  ipcMain.handle('updates:check', () => deps.updateChecks().check())
  // @@@5837 界面随时可以来问「现在是什么状态」—— 横幅与「设置→关于」挂载时各问一次,所以
  // 整窗重载、用户关掉横幅、下好那一刻窗口不在,都不会让「包已下好、等你按一下」这条事实消失。
  // 渲染层那一侧是可选能力(AppPlatform.updateState):web/移动端没有更新这件事,答不上来就跳过。
  ipcMain.handle('updates:state', () => deps.updaterState().current)
  ipcMain.handle('updates:download', () => deps.downloadUpdate()) // @@@1578 用户点「更新」才下
  ipcMain.handle('updates:install', () => deps.installUpdate())
  // @@@5758 更新说明**由主进程去取**。渲染层的 origin 是 gugu-app://app(corsEnabled),去下载站属于
  // 跨源,而下载站一个 Access-Control-Allow-Origin 都不发 —— 浏览器层当场拦掉,产品里就是那句
  // 「暂时取不到更新说明」。2026-09-18 在同样的 scheme 下实测:渲染层 TypeError: Failed to fetch,
  // 主进程云请求 200。主进程没有同源策略,这条路本来就不该走渲染层。
  // 取不到返回 null(调用方回落本机缓存,❌ 不当成「没有更新说明」),但原因必须进日志 ——
  // 之前渲染层那个空 catch 把它吞了,查了一轮才找到。
  ipcMain.handle('updates:changelog', async (): Promise<unknown> => {
    // @@@5813 按**运行时**的平台取 —— 站上每个端一条自己的版本线。
    const url = changelogUrl(process.platform)
    if (url === null) {
      deps.updaterLogger().warn({ platform: process.platform }, '[updater] 这个平台在帮助中心里没有发布说明页')
      return null
    }
    try {
      const res = await egress.fetch(url, { cache: 'no-cache' })
      if (!res.ok) {
        deps.updaterLogger().warn({ url, status: res.status }, '[updater] 更新说明取回来了但状态码不对')
        return null
      }
      return await res.json()
    } catch (error) {
      deps.updaterLogger().warn({ url, err: error instanceof Error ? error.message : String(error) }, '[updater] 更新说明取不回来')
      return null
    }
  })
}

/**
 * What the auth and opened-link channels read from main.ts, each read when a channel is invoked: `mainWindow` is
 * reassigned, and the link scheme (from the env main.ts reads at load) and the mailbox are declared further down.
 */
interface AuthLinkIpcDeps {
  mainWindow: () => BrowserWindow | null
  linkScheme: () => string
  openedLinks: () => OpenedLinkMailbox
}

/** App version, OAuth redirect and browser hand-offs, and the opened-links mailbox of the main window. */
export function registerAuthLinkIpcHandlers(deps: AuthLinkIpcDeps): void {
  ipcMain.handle('app:get-version', () => app.getVersion())
  ipcMain.handle('auth:oauth-redirect', () => `${deps.linkScheme()}://auth/callback`)
  ipcMain.handle('opened-links:take', (event) => {
    if (event.sender !== deps.mainWindow()?.webContents) throw new Error('Opened links are only available to the main window')
    return deps.openedLinks().take()
  })
  ipcMain.handle('opened-links:open', (event) => {
    if (event.sender !== deps.mainWindow()?.webContents) throw new Error('Opened links are only available to the main window')
    return deps.openedLinks().takeToOpen()
  })
  ipcMain.handle('auth:open-browser', async (event, raw: unknown) => {
    if (event.sender !== deps.mainWindow()?.webContents || typeof raw !== 'string') throw new Error('Invalid OAuth browser request')
    const redirectTo = new URL(raw).searchParams.get('redirect_to')
    if (!redirectTo || !isOAuthAttemptRedirect(redirectTo, `${deps.linkScheme()}://auth/callback`)) throw new Error('Invalid OAuth attempt callback')
    await shell.openExternal(googleAuthorizationUrl(raw, getSupabaseUrl(), redirectTo))
  })
  ipcMain.handle('auth:open-link-browser', async (event, value: unknown) => {
    if (event.sender !== deps.mainWindow()?.webContents || !value || typeof value !== 'object') throw new Error('Invalid identity linking browser request')
    const { url, redirectTo } = value as { url?: unknown; redirectTo?: unknown }
    if (typeof url !== 'string' || typeof redirectTo !== 'string'
      || !isOAuthAttemptRedirect(redirectTo, `${deps.linkScheme()}://auth/callback`)) throw new Error('Invalid identity linking callback')
    await shell.openExternal(googleIdentityLinkUrl(url, getSupabaseUrl()))
  })
}
