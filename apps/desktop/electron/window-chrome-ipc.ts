import { updateMacSidebarWindowControls } from './mac-sidebar-window-controls'
import { app, BrowserWindow, ipcMain } from 'electron'
import { followAppPresence } from './app-presence'
import { hostCopy, hostLocaleInstalled } from './host-locale-store'
import { createLogger } from './lib/logger'
import { runWindowMenuCommand } from './window-menu-commands'
import { DEVICE_PREFERENCES_READ_CHANNEL, DEVICE_PREFERENCES_WRITE_CHANNEL, WINDOW_SETTINGS_CHANNEL } from '../shared/device-preferences'
import { installationSnapshot } from '@gugu/core/cloud/optionalServices'
import { FIRST_FRAME_CHANNEL, type FirstFrameAnswer, type FirstFrameRequest } from '../shared/first-frame'
import { HOST_SYSTEM_LANGUAGES_CHANNEL } from '../shared/host-localization'
import { isWindowMenuCommand } from '../shared/window-menu-commands'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/** Handlers read the shared state when the event arrives. */
interface WindowChromeIpcDeps {
  /** Writes main.ts's `unreadChatMessages`. */
  setUnreadChatMessages: (count: number) => void
  applyUnreadBadge: () => void
  state: {
    mainWindow: BrowserWindow | null
    hostThemeColors: Record<string, string> | undefined
    hostGround: string | undefined
    emdashBridgeModule: EmdashBridgeModule | null
  }
  applyHostLocale: () => void
  windowMenuLogger: ReturnType<typeof createLogger>
  readWindowTone: () => string
  syncWindowTone: (tone: unknown) => void
  tellHostPresentationChanged: () => void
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
    state,
    applyHostLocale,
    windowMenuLogger,
    readWindowTone,
    syncWindowTone,
    tellHostPresentationChanged,
  } = deps

  // IPC: 渲染层报「未读聊天消息数」,它就是角标的全部(#6433)。
  // ❌ 别在这里直接 setBadgeCount —— 托盘图、任务栏 overlay 与角标开关都在 applyUnreadBadge 里一起算。
  let badge: number | null = null
  ipcMain.on('set-badge', (_event, count: number) => {
    const next = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
    if (next !== badge) createLogger('tray').info({ count: next }, 'unread badge from the page')
    badge = next
    setUnreadChatMessages(next)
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
  const sendAppActive = (): void => { state.mainWindow?.webContents.send('app:active-changed', isAppActive()) }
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
  ipcMain.on('window-chrome:sidebar-progress', (event, progress: unknown) => {
    const win = state.mainWindow
    if (process.platform !== 'darwin' || !win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return
    if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) return
    updateMacSidebarWindowControls(win, progress)
  })
  ipcMain.on('window-chrome:get-labels', (event) => {
    event.returnValue = hostCopy().windowChrome
  })
  // @@@window-tone — 渲染层是主题真值的唯一写入者,落属性时顺带告诉主进程,主进程只被告知。
  ipcMain.on('window:sync-tone', (event, tone: unknown, colors: Record<string, string> | undefined, ground: string | undefined) => {
    // @@@app-theme-colors 主题的配色只听主窗的:别的窗口也发 tone,但它们的文档不带主题样式表。
    const colorsChanged = event.sender === state.mainWindow?.webContents && JSON.stringify(colors) !== JSON.stringify(state.hostThemeColors)
    if (colorsChanged) state.hostThemeColors = colors
    if (event.sender === state.mainWindow?.webContents) state.hostGround = ground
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
  // @@@first-frame — this device's preferences before the renderer's first frame (shared/first-frame.ts), with the one-time
  // move of the old preference keys. The window loads after the session page module (loadMainWindowContents), so it is
  // there; a failure is logged and answered with null (and nothing settled).
  ipcMain.on(FIRST_FRAME_CHANNEL, (event, request: FirstFrameRequest) => {
    const answer: FirstFrameAnswer = {
      devicePreferences: null, settled: [],
      installation: event.sender === state.mainWindow?.webContents ? installationSnapshot() : null,
    }
    try {
      const preferences = state.emdashBridgeModule?.answerDevicePreferences(request.storedPreferences)
      if (preferences) Object.assign(answer, preferences)
    } catch (error) {
      createLogger('device-preferences').error({ error: String(error) }, 'device preferences could not be read; the renderer reads them later, the old keys stay')
    }
    event.returnValue = answer
  })
  const bridge = (): EmdashBridgeModule => {
    if (!state.emdashBridgeModule) throw new Error('The session page module did not load')
    return state.emdashBridgeModule
  }
  ipcMain.handle(DEVICE_PREFERENCES_READ_CHANNEL, () => bridge().devicePreferencesNow())
  ipcMain.handle(DEVICE_PREFERENCES_WRITE_CHANNEL, (_event, next: unknown) => bridge().writeDevicePreferences(next))
  ipcMain.handle(WINDOW_SETTINGS_CHANNEL, (_event, settings: Parameters<EmdashBridgeModule['applyWindowSettings']>[0]) => bridge().applyWindowSettings(settings))
  return { appPresence }
}
