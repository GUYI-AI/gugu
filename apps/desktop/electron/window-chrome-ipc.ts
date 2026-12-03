import { app, BrowserWindow, ipcMain } from 'electron'
import { followAppPresence } from './app-presence'
import { hostCopy, hostLocaleInstalled } from './host-locale-store'
import { createLogger } from './lib/logger'
import { runWindowMenuCommand } from './window-menu-commands'
import { FIRST_FRAME_CHANNEL, type FirstFrameAnswer, type FirstFrameRequest } from '../shared/first-frame'
import { HOST_SYSTEM_LANGUAGES_CHANNEL } from '../shared/host-localization'
import { isWindowMenuCommand } from '../shared/window-menu-commands'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/**
 * What the window-chrome registrations use from main.ts. Its `let`s are read through getters (and written through
 * setters where a handler assigns one), so a handler sees the value at the time it runs, as it did inline.
 */
interface WindowChromeIpcDeps {
  /** Writes main.ts's `unreadChatMessages`. */
  setUnreadChatMessages: (count: number) => void
  applyUnreadBadge: () => void
  mainWindow: () => BrowserWindow | null
  applyHostLocale: () => void
  windowMenuLogger: ReturnType<typeof createLogger>
  hostThemeColors: () => Record<string, string> | undefined
  setHostThemeColors: (colors: Record<string, string> | undefined) => void
  readWindowTone: () => string
  syncWindowTone: (tone: unknown) => void
  tellHostPresentationChanged: () => void
  /** main.ts's `emdashBridgeModule`: declared further down main.ts and set once the session page module has loaded. */
  emdashBridgeModule: () => EmdashBridgeModule | null
}

/**
 * The window chrome's IPC: the unread badge, the frameless title bar's controls and menu, whether Gugu is in front,
 * the window tone, the system languages and the first frame. Registered at load time from main.ts, in this order.
 * Returns the app presence, which main.ts also reads later on.
 */
export function registerWindowChromeIpcHandlers(deps: WindowChromeIpcDeps): { appPresence: ReturnType<typeof followAppPresence> } {
  const {
    setUnreadChatMessages,
    applyUnreadBadge,
    mainWindow,
    applyHostLocale,
    windowMenuLogger,
    hostThemeColors,
    setHostThemeColors,
    readWindowTone,
    syncWindowTone,
    tellHostPresentationChanged,
    emdashBridgeModule,
  } = deps

  // IPC: 渲染层报「未读聊天消息数」,它就是角标的全部(#6433)。
  // ❌ 别在这里直接 setBadgeCount —— 托盘图、任务栏 overlay 与角标开关都在 applyUnreadBadge 里一起算。
  ipcMain.on('set-badge', (_event, count: number) => {
    setUnreadChatMessages(Number.isFinite(count) && count > 0 ? Math.floor(count) : 0)
    applyUnreadBadge()
  })

  // @@@822 frameless 自绘标题栏的窗口控制 —— Windows/Linux 无原生边框时,renderer 的 <WindowControls> 经此驱动。
  // 用事件来源窗口(BrowserWindow.fromWebContents)而非全局 mainWindow,兼容多窗(widget)。
  ipcMain.on('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize())
  ipcMain.on('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close())
  // File → Exit in the Windows title bar. Every quit entry (this, the tray, the native menu, Cmd+Q) is app.quit();
  // before-quit raises isQuitting and runs the shutdown, so the close-to-tray interception lets the window go.
  ipcMain.on('app:quit', () => app.quit())
  ipcMain.on('window:is-maximized-sync', (event) => { event.returnValue = BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false })
  // @@@app-active 「App 在前台」= 咕咕有一扇窗口拿着焦点(快速聊天小窗也是主窗渲染层画的,它在前台也算)。
  // 渲染层的 visibilityState 答不了这个:主窗关了 backgroundThrottling,最小化、被遮住、切到别的应用时页面照样 visible,
  // 眼前那条会话就永远不弹通知、新消息一到就被标成已读(lib/onScreenChat.ts 读的就是这里)。
  const isAppActive = (): boolean => BrowserWindow.getFocusedWindow() !== null
  ipcMain.handle('app:is-active', () => isAppActive())
  const sendAppActive = (): void => { mainWindow()?.webContents.send('app:active-changed', isAppActive()) }
  app.on('browser-window-focus', sendAppActive)
  // 「跟随系统」的语言:系统语言可能在咕咕不在前台时变了,回到前台时重新解析一次(变了才动托盘、菜单)。
  app.on('browser-window-focus', () => { if (hostLocaleInstalled()) applyHostLocale() })
  app.on('browser-window-blur', sendAppActive)
  // @@@app-presence — in Gugu or not, for the reads on a return (electron/app-presence.ts).
  const appPresence = followAppPresence((present) => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('app:presence-changed', present)
  })
  ipcMain.handle('app:is-present', () => appPresence.present())
  // @@@win-titlebar-row — Windows 标题栏「编辑 / 视图」菜单的命令(清单与理由见 window-menu-commands.ts)。
  ipcMain.on('window:menu-command', (event, command: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    if (!isWindowMenuCommand(command)) {
      windowMenuLogger.error({ command }, '标题栏菜单送来了清单外的命令,已拒收')
      return
    }
    void runWindowMenuCommand(command, { contents: event.sender, window }).catch(error => windowMenuLogger.error({ error }, 'Window menu command failed'))
  })
  ipcMain.on('window-chrome:get-labels', (event) => {
    event.returnValue = hostCopy().windowChrome
  })
  // @@@window-tone — 渲染层是主题真值的唯一写入者,落属性时顺带告诉主进程,主进程只被告知。
  ipcMain.on('window:sync-tone', (event, tone: unknown, colors: Record<string, string> | undefined) => {
    // @@@app-theme-colors 主题的配色只听主窗的:别的窗口也发 tone,但它们的文档不带主题样式表。
    const colorsChanged = event.sender === mainWindow()?.webContents && JSON.stringify(colors) !== JSON.stringify(hostThemeColors())
    if (colorsChanged) setHostThemeColors(colors)
    const toneBefore = readWindowTone()
    syncWindowTone(tone)
    if (colorsChanged && readWindowTone() === toneBefore) tellHostPresentationChanged()
  })
  // @@@host-system-languages — renderer 判定「跟随系统」的唯一真值源。**不能**让 renderer 自己读
  // navigator.languages:Electron 把 Chromium 界面语言排在那个列表首位(中文 macOS 实测 ['en-US',
  // 'zh-Hans-CN']),会把中文系统解析成 en-US。同步应答,因为 renderer 首帧前就要用。
  ipcMain.on(HOST_SYSTEM_LANGUAGES_CHANNEL, (event) => {
    event.returnValue = app.getPreferredSystemLanguages()
  })
  // @@@first-frame — the renderer's view state and this device's preferences before its first frame (shared/first-frame.ts),
  // with the one-time move of the old preference keys. The window loads after the session page module
  // (loadMainWindowContents), so it is there; a part that fails is logged and answered with null (and nothing settled).
  ipcMain.on(FIRST_FRAME_CHANNEL, (event, request: FirstFrameRequest) => {
    const answer: FirstFrameAnswer = { viewState: null, devicePreferences: null, settled: [] }
    try {
      answer.viewState = emdashBridgeModule()?.viewStateSnapshot() ?? null
    } catch (error) {
      createLogger('view-state').error({ error: String(error) }, 'view state snapshot failed; the renderer starts without it')
    }
    try {
      const preferences = emdashBridgeModule()?.answerDevicePreferences(request.storedPreferences)
      if (preferences) Object.assign(answer, preferences)
    } catch (error) {
      createLogger('device-preferences').error({ error: String(error) }, 'device preferences could not be read; the renderer reads them later, the old keys stay')
    }
    event.returnValue = answer
  })
  return { appPresence }
}
