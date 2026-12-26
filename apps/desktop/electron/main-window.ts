// The main window, split out of main.ts: building the BrowserWindow from the remembered window state, its close-to-tray,
// zoom, navigation, crash and maximize listeners, the aux-window policy, and the first load.
import { app, BrowserWindow, screen, type Tray } from 'electron'
import { SIDEBAR_TRAFFIC_LIGHT_POSITION } from '@shared/window-chrome-native'
import { createLogger } from './lib/logger'
import { join } from 'path'
import { mainWindowSize } from './main-window-size'
import { manageMainWindowState, openMainWindowState } from './main-window-state'
import { setMainWindow } from './ipc-bridge'
import { attachAuxWindows } from './aux-window'
import { resourceMonitorWindow } from './resource-monitor-window'
import { attachTabHistorySwipe } from './tab-history-swipe'
import { watchNavigations } from './sessionpage/fatal-boot'
import { reportShellCspViolations } from './shell-csp-report'
import { hardenWebPreferences } from './devtools-lock'
import { PAGE_FULLSCREEN_PREFERENCES } from './page-fullscreen'
import type { createMainRendererGoneHandler, createMainRendererResponsivenessLog } from './renderer-crash-recovery'
import type { createMenuCloseRouting } from './menu-close-routing'
import type { configureAutoUpdater, createUpdateHost } from './update-host'

/** What the body reads and writes in main.ts. The lets stay declared there, so every other reader sees them as before. */
interface MainWindowDeps {
  /** main.ts `let mainWindow`: read back after it is stored, and again inside every listener. */
  mainWindow: () => BrowserWindow | null
  /** Stores the new window in main.ts `let mainWindow` the moment it is built, as the assignment did. */
  assignMainWindow: (win: BrowserWindow) => void
  /** The colour a window shows where its page has not drawn (main-window-presentation @@@window-tone): the theme's --bg. */
  windowBackground: () => string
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

const hasSavedPosition = ({ x, y }: { x?: number; y?: number }) => x != null && y != null

function createMainWindow(loadContents: boolean, deps: MainWindowDeps): void {
  const {
    mainWindow, assignMainWindow, windowBackground, IS_TEST_MODE, isQuitting, tray, updateQuit,
    updaterLogger, maybeShowCloseToTrayHint, mainRendererDocument, setMainRendererDocument, menuCloseRouting,
    handleMainRendererGone, mainRendererResponsiveness, reconcileSessionpagePlatformOnResume, loadMainWindowContents,
  } = deps
  const { width: defaultWidth, height: defaultHeight } = mainWindowSize(screen.getPrimaryDisplay().workAreaSize)
  const winState = openMainWindowState({ defaultWidth, defaultHeight })
  const display = hasSavedPosition(winState) ? screen.getDisplayMatching(winState) : screen.getPrimaryDisplay()
  const isMac = process.platform === 'darwin'
  assignMainWindow(new BrowserWindow({
    x: winState.x,
    y: winState.y,
    ...mainWindowSize(display.workArea, winState),
    // @@@desktop-never-mobile (#3566): a small work area still uses the desktop shell.
    show: false,
    // The renderer follows the sidebar’s fold progress after the main window loads.
    ...(isMac
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: SIDEBAR_TRAFFIC_LIGHT_POSITION }
      : { frame: false }),
    // @@@window-tone — 见上面那段:默认浅色,渲染层落 data-theme 后同步改写。
    backgroundColor: windowBackground(),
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
      // @@@ui-zoom — 默认 100%。加载后仍需覆盖 Chromium 按 origin 持久化的旧值。
      // @@@ui-zoom Owner chose 100% on 2026-07-21 for denser work; the earlier chat default was 110% (125% was too large). Zoom the app, not the design's pixel dimensions.
      zoomFactor: 1.0,
      ...PAGE_FULLSCREEN_PREFERENCES,
    })
  }))

  // #7274 只在开窗那一次露面:Electron 在窗里的网页(会话浏览器页签,agent 在后台会话里打开 / 跳转网页时)画出第一帧
  // 时会再报一次 ready-to-show,`show()` 在 macOS 上会把整个咕咕拉到最前台 —— 人正在用的别的 App 就被抢走了(实测)。
  attachTabHistorySwipe(mainWindow()!)
  mainWindow()!.once('ready-to-show', () => {
    if (!IS_TEST_MODE) mainWindow()?.show()
    createLogger('process').info('main window ready to show')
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
  manageMainWindowState(winState, mainWindow()!)

  // @@@ui-zoom — 每次加载回到 100%。Cmd/Ctrl +/- 仍可在本次加载内临时调整。
  // @@@ui-zoom Chromium can override webPreferences with per-origin persisted zoom (for example a saved 125%). Apply 100% again after navigation; temporary keyboard zoom still works.
  mainWindow()!.webContents.on('did-finish-load', () => mainWindow()?.webContents.setZoomFactor(1))
  // 页面正被导航换掉时报上来的「会话页资源没载入」不是资源坏了(sessionpage/fatal-boot.ts)。
  watchNavigations(mainWindow()!.webContents)
  reportShellCspViolations(mainWindow()!.webContents)
  const contents = mainWindow()!.webContents
  const id = contents.id
  // A new document, a crashed renderer or a destroyed page has not claimed ⌘W.
  contents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details.isMainFrame === false || details.isSameDocument === true) return
    mainRendererResponsiveness.stop()
    setMainRendererDocument(mainRendererDocument() + 1)
    menuCloseRouting.release(id)
  })
  contents.on('render-process-gone', (_event, details) => {
    mainRendererResponsiveness.onProcessGone()
    menuCloseRouting.release(id)
    void handleMainRendererGone(details.reason, details.exitCode)
  })
  contents.once('destroyed', () => {
    mainRendererResponsiveness.stop()
    menuCloseRouting.release(id)
  })
  contents.on('unresponsive', mainRendererResponsiveness.onUnresponsive)
  contents.on('responsive', mainRendererResponsiveness.onResponsive)

  // @@@822 frameless: 向 renderer 同步最大化状态,自绘控制按钮据此切换 最大化/还原 图标。
  mainWindow()!.on('maximize', () => mainWindow()?.webContents.send('window:maximized-changed', true))
  mainWindow()!.on('unmaximize', () => mainWindow()?.webContents.send('window:maximized-changed', false))
  // 上面关了 backgroundThrottling,最小化、收进托盘时页面照样「看得见」、rAF 照跑:由这里告诉界面,小鸟据此停画。
  // macOS 实测遮挡不触发 windowSeen，最小化才触发；不能拿 show / hide 当遮挡检测。

  // window.open:咕咕子窗口(一块会话 / 一个 App 单独成窗)放行,其余交给系统浏览器。
  attachAuxWindows(mainWindow()!, windowBackground, [resourceMonitorWindow])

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
