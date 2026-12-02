// The main window, split out of main.ts: building the BrowserWindow from the remembered window state, its close-to-tray,
// zoom, navigation, crash and maximize listeners, the aux-window policy, and the first load.
import { app, BrowserWindow, screen, type Tray } from 'electron'
import { createLogger } from './lib/logger'
import { join } from 'path'
import { mainWindowSize } from './main-window-size'
import { openMainWindowState } from './main-window-state'
import { setMainWindow } from './ipc-bridge'
import { TRAFFIC_LIGHT_POSITION } from '@shared/window-chrome-native'
import { attachAuxWindows } from './aux-window'
import { resourceMonitorWindow } from './resource-monitor-window'
import { attachTabHistorySwipe } from './tab-history-swipe'
import { watchNavigations } from './sessionpage/fatal-boot'
import { hardenWebPreferences } from './devtools-lock'
import { PAGE_FULLSCREEN_PREFERENCES } from './page-fullscreen'
import type { createMainRendererGoneHandler, createMainRendererResponsivenessLog } from './renderer-crash-recovery'
import type { createMenuCloseRouting } from './menu-close-routing'
import type { configureAutoUpdater, createUpdateHost } from './update-host'

type WindowTone = 'light' | 'dark'

/** What the body reads and writes in main.ts. The lets stay declared there, so every other reader sees them as before. */
export interface MainWindowDeps {
  /** main.ts `let mainWindow`: read back after it is stored, and again inside every listener. */
  mainWindow: () => BrowserWindow | null
  /** Stores the new window in main.ts `let mainWindow` the moment it is built, as the assignment did. */
  assignMainWindow: (win: BrowserWindow) => void
  /** main.ts `const WINDOW_TONE_BG`, under its @@@window-tone note (the one the body's "见上面那段" points to). */
  WINDOW_TONE_BG: Readonly<Record<WindowTone, string>>
  readWindowTone: () => WindowTone
  /** main.ts `const IS_TEST_MODE`. */
  IS_TEST_MODE: boolean
  /** main.ts `let isQuitting`: read when the window is asked to close. */
  isQuitting: () => boolean
  /** main.ts `let tray`: read when the window is asked to close. */
  tray: () => Tray | null
  /** main.ts `const updateQuit`, declared after createWindow: read when the window is asked to close. */
  updateQuit: () => ReturnType<typeof createUpdateHost>['updateQuit']
  /** main.ts `const updaterLogger`, declared after createWindow: read when the window is asked to close. */
  updaterLogger: () => ReturnType<typeof configureAutoUpdater>['updaterLogger']
  maybeShowCloseToTrayHint: () => Promise<void>
  /** main.ts `let mainRendererDocument`: bumped on each new main-frame document. */
  mainRendererDocument: () => number
  setMainRendererDocument: (value: number) => void
  /** main.ts `const menuCloseRouting`. */
  menuCloseRouting: ReturnType<typeof createMenuCloseRouting>
  /** main.ts `const handleMainRendererGone`. */
  handleMainRendererGone: ReturnType<typeof createMainRendererGoneHandler>
  /** main.ts `const mainRendererResponsiveness`. */
  mainRendererResponsiveness: ReturnType<typeof createMainRendererResponsivenessLog>
  /** main.ts `let reconcileSessionpagePlatformOnResume`: read each time the window gains focus. */
  reconcileSessionpagePlatformOnResume: () => (() => Promise<void>) | null
  loadMainWindowContents: () => void
}

export function createMainWindow(loadContents: boolean, deps: MainWindowDeps): void {
  const {
    mainWindow, assignMainWindow, WINDOW_TONE_BG, readWindowTone, IS_TEST_MODE, isQuitting, tray, updateQuit,
    updaterLogger, maybeShowCloseToTrayHint, mainRendererDocument, setMainRendererDocument, menuCloseRouting,
    handleMainRendererGone, mainRendererResponsiveness, reconcileSessionpagePlatformOnResume, loadMainWindowContents,
  } = deps
  const { width: defaultWidth, height: defaultHeight } = mainWindowSize(screen.getPrimaryDisplay().workAreaSize)
  const winState = openMainWindowState({ defaultWidth, defaultHeight })
  const display = winState.x == null || winState.y == null
    ? screen.getPrimaryDisplay()
    : screen.getDisplayMatching(winState)
  const isMac = process.platform === 'darwin'
  assignMainWindow(new BrowserWindow({
    x: winState.x,
    y: winState.y,
    ...mainWindowSize(display.workArea, winState),
    // @@@desktop-never-mobile (#3566): a small work area still uses the desktop shell.
    show: false,
    // @@@822 frameless 统一标题栏(跨平台一致): Mac 用 hiddenInset 保留原生交通灯并对齐 68px 导航栏
    //   ({x:5,y:14});三颗灯右侧留出少量呼吸。Windows/Linux 完全无边框(frame:false),
    //   由 renderer 的 <WindowControls> 自绘 min/max/close — 不再露原生 GTK/系统标题栏。
    //   (titleBarStyle:hiddenInset 仅 mac 生效;旧版无条件设 → Win/Linux 回落原生边框 = 本 issue 根因。)
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHT_POSITION }
      : { frame: false }),
    // @@@window-tone — 见上面那段:默认浅色,渲染层落 data-theme 后同步改写。
    backgroundColor: WINDOW_TONE_BG[readWindowTone()],
    // @@@devtools-lock — 锁定态下把 devTools 关到 Electron 层(openDevTools 直接不生效)。
    webPreferences: hardenWebPreferences({
      preload: join(__dirname, 'preload.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false, // Only the shell document receives its IPC preload.
      webviewTag: true,
      // @@@renderer-is-auth-server — the renderer is not just UI: it holds the Supabase session and the
      // main-process device-runtime gets owner tokens only from what it pushes (human-auth-session:write, refreshed
      // on the renderer's timers). Chromium's default backgroundThrottling pauses a hidden/occluded/
      // minimized renderer's timers+event loop → the refresh stalls, the pushed token expires → the runtime loses auth,
      // its agent_runtime_state writes RLS-fail as "not writable", and #1609 reaps (SIGTERMs) the live
      // codex. So the agent the user is actively talking to silently dies whenever the window isn't
      // foreground (minimize / occlude / headless test). The renderer must stay responsive regardless of
      // window visibility → never throttle it.
      backgroundThrottling: false,
      // @@@ui-zoom — 全局界面缩放因子。当聊天工具时 owner 实测取 110%（125% 偏大）；
      // 2026-07-21 owner 改把它当生产力工具用，要更高信息密度 → 收到 100%（默认 1.0）。
      // 应用级缩放，不动逐像素核对过的设计稿 px；Cmd/Ctrl +/- 仍可临时调（菜单自带 zoom roles）。
      // 注:已装机用户若之前 Cmd+ 调过、Chromium 会按 origin 持久化那个值 → 需 Cmd+0 归位到此默认。
      zoomFactor: 1.0,
      ...PAGE_FULLSCREEN_PREFERENCES,
    })
  }))

  // #7274 只在开窗那一次露面:Electron 在窗里的网页(会话浏览器页签,agent 在后台会话里打开 / 跳转网页时)画出第一帧
  // 时会再报一次 ready-to-show,`show()` 在 macOS 上会把整个咕咕拉到最前台 —— 人正在用的别的 App 就被抢走了(实测)。
  attachTabHistorySwipe(mainWindow()!)
  mainWindow()!.once('ready-to-show', () => {
    if (!IS_TEST_MODE) {
      mainWindow()?.show()
    }
  })

  // 关窗就是收进托盘,只有 isQuitting 立起来才放行。
  // 托盘没建出来时,关窗就是退出。
  mainWindow()!.on('close', (e) => {
    const intercepted = !isQuitting() && tray() !== null
    // @@@5793 探针:更新那条路全靠这个 close 真的关得掉(Electron 关完所有窗口才调 app.quit())。
    // 上一轮只能从「进程没退」反推它被拦了,拿不到直接读数。留一行,下次快慢都一眼定位:
    // 没有这行 = 关窗事件根本没来(那就不是拦截的问题);有且 intercepted=false = 放行了。
    if (updateQuit().forUpdate) {
      updaterLogger().info({ intercepted, isQuitting: isQuitting() }, '[updater] 主窗口收到关闭请求')
    }
    if (intercepted) {
      e.preventDefault()
      mainWindow()?.hide()
      void maybeShowCloseToTrayHint()
    } else if (!isQuitting()) {
      app.quit()
    }
  })
  winState.manage(mainWindow()!)

  // @@@ui-zoom — 强制把界面缩放钉到 100%。webPreferences.zoomFactor 只是「初始值」,一旦用户
  // Cmd+/- 调过、Chromium 会按 origin 持久化那个值并**覆盖** zoomFactor(经典 Electron 坑)——所以
  // 单改 zoomFactor 对「之前手动放大到 125% 的老用户」无效。这里在每次页面加载完成后显式 setZoomFactor(1)
  // 覆盖持久值,确保基准恒为 100%(owner 从聊天工具→生产力工具、要更高信息密度)。Cmd/Ctrl +/- 仍可
  // 会话内临时调,只是整窗重载/重启会回到 100%。
  mainWindow()!.webContents.on('did-finish-load', () => mainWindow()?.webContents.setZoomFactor(1))
  // 页面正被导航换掉时报上来的「会话页资源没载入」不是资源坏了(sessionpage/fatal-boot.ts)。
  watchNavigations(mainWindow()!.webContents)
  {
    const contents = mainWindow()!.webContents
    const id = contents.id
    // A new document, a crashed renderer or a destroyed page has not claimed ⌘W (yet): the menu closes the window.
    contents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
      if (details?.isMainFrame !== false && details?.isSameDocument !== true) {
        setMainRendererDocument(mainRendererDocument() + 1)
        menuCloseRouting.release(id)
      }
    })
    contents.on('render-process-gone', () => menuCloseRouting.release(id))
    contents.once('destroyed', () => menuCloseRouting.release(id))
  }
  mainWindow()!.webContents.on('render-process-gone', (_event, details) => {
    void handleMainRendererGone(details.reason, details.exitCode)
  })
  mainWindow()!.webContents.on('unresponsive', mainRendererResponsiveness.onUnresponsive)
  mainWindow()!.webContents.on('responsive', mainRendererResponsiveness.onResponsive)

  // @@@822 frameless: 向 renderer 同步最大化状态,自绘控制按钮据此切换 最大化/还原 图标。
  mainWindow()!.on('maximize', () => mainWindow()?.webContents.send('window:maximized-changed', true))
  mainWindow()!.on('unmaximize', () => mainWindow()?.webContents.send('window:maximized-changed', false))
  // 上面关了 backgroundThrottling,最小化、收进托盘时页面照样「看得见」、rAF 照跑:由这里告诉界面,小鸟据此停画。
  // macOS 实测遮挡不触发 windowSeen，最小化才触发；不能拿 show / hide 当遮挡检测。

  // window.open:咕咕子窗口(一块会话 / 一个 App 单独成窗)放行,其余交给系统浏览器。
  attachAuxWindows(mainWindow()!, () => WINDOW_TONE_BG[readWindowTone()], [resourceMonitorWindow])

  setMainWindow(mainWindow()!)
  // A real sleep emits powerMonitor.resume, while a stopped process resumed by the OS/test
  // harness may only regain the foreground. Both signals represent the same user-visible wake
  // boundary, so feed focus through the existing wall-clock reconciliation path as well.
  mainWindow()!.on('focus', () => {
    const reconcile = reconcileSessionpagePlatformOnResume()
    if (reconcile) {
      void reconcile().catch((error) => {
        createLogger('sessionpage/platform').error({ err: error }, '平台凭据前台恢复对账失败')
      })
    }
  })
  if (loadContents) loadMainWindowContents()
}

export function createMainWindowHost(readDeps: () => MainWindowDeps): (loadContents?: boolean) => void {
  return (loadContents = true) => createMainWindow(loadContents, readDeps())
}

export function createMainWindowFocus(state: { readonly window: BrowserWindow | null }): () => void {
  return () => {
    if (!state.window || state.window.isDestroyed()) return
    if (state.window.isMinimized()) state.window.restore()
    if (!state.window.isVisible()) state.window.show()
    state.window.focus()
  }
}
