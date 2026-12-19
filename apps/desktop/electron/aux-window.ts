import { BrowserWindow, shell, type BrowserWindowConstructorOptions, type IpcMain, type WebContents } from 'electron'
import { AUX_WINDOW_FOCUS, AUX_WINDOW_HIDE, AUX_WINDOW_SHOW, BUILD_TAG_WINDOW_NAME, HOST_LAYER_WINDOW_NAME, isAuxWindowRequest, isBuildTagWindowName, isHostLayerWindowName } from '@shared/aux-window'
import { TRAFFIC_LIGHT_POSITION } from '@shared/window-chrome-native'
import { hardenWebPreferences } from './devtools-lock'
import { PAGE_FULLSCREEN_PREFERENCES } from './page-fullscreen'
import { openBuildTagLayer } from './build-tag-window'
import { openHostLayer } from './host-layer'
import { serveWindowLayers, windowLayerOptions, windowLayerResponse } from './window-layers'
import { attachTabHistorySwipe } from './tab-history-swipe'
import { createLogger } from './lib/logger'
import { reportShellCspViolations } from './shell-csp-report'

/**
 * A link that leaves the app from any of these windows (a new window asked for, or a page change) goes to the system
 * only if it is a web, mail or phone link; anything else is refused and logged. A settings deep link has its own IPC.
 */
export function openOutside(url: string): void {
  if (/^(https?|mailto|tel):/i.test(url)) void shell.openExternal(url)
  else createLogger('aux-window').warn({ scheme: url.split(':', 1)[0] }, 'Refused to open a link outside the app')
}

/**
 * 咕咕的子窗口(一整块会话、一个 App 单独成窗,照 VS Code 的浮动编辑器窗口):渲染层 `window.open` 一扇同源空白窗,
 * 再把那块的界面直接画进去 —— 同一个渲染进程、同一份数据,❌ 不另起一个咕咕(那会多出一套同步与写库)。
 *
 * 所以这扇窗必须和主窗同进程:`sandbox:false` 要显式写(子窗默认沙盒,沙盒不同就分进程、`window.open` 拿到 null)。
 * 不给 preload:子窗里不跑任何自己的脚本,界面全由主窗那边画。外观:mac 同主窗(原生红绿灯压在页签条左端,页签条
 * 就是标题栏);Windows / Linux 用系统自己的标题栏 —— 主窗那三颗自绘按钮走的是「发消息的那扇窗」,从这边按会作用到
 * 主窗,不能照搬;系统标题栏在顶上一行,正是 Windows 应用的标准样子(主窗在 Windows 上也是顶上一行标题栏)。
 */
function auxWindowOptions(backgroundColor: string): BrowserWindowConstructorOptions {
  const isMac = process.platform === 'darwin'
  return {
    width: 1040,
    height: 760,
    minWidth: 480,
    minHeight: 360,
    // 藏着建:主窗界面把那块画进来、首帧有了内容才露出来(AUX_WINDOW_SHOW),❌ 先露一扇空白窗。
    show: false,
    backgroundColor,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHT_POSITION } : {}),
    webPreferences: hardenWebPreferences({
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // App 的页是 <webview>(浏览器页签是独立 Chrome 的画面,不用它)。
      webviewTag: true,
      // 同主窗:后台的窗也要照常跑(终端、App 页)。
      backgroundThrottling: false,
      ...PAGE_FULLSCREEN_PREFERENCES,
    }),
  }
}

/**
 * 有自己外观与显隐的那几扇子窗(资源监视器):按名字认,外观用它自己的,建好交给它管。
 * 关它们的窗是「收起」,真关(主窗重载)用 destroy。
 */
export type SpecialAuxWindow = {
  name: string
  options: (backgroundColor: string) => BrowserWindowConstructorOptions
  adopt: (child: BrowserWindow) => void
}

/**
 * 主窗能换到的页面：应用自己的页面(同一协议、同一 host 和端口：重载)。❌ 比 origin:
 * `blob:gugu-app://app/…` 的源就是应用的源;主进程的 URL 对 gugu-app: 这种非特殊协议又只给 'null'。
 */
/** 每扇主窗开出的普通子窗(不含有自己外观与显隐的那几扇),按窗口名记:露出来的请求只认开它的那扇主窗。 */
const plainChildren = new WeakMap<WebContents, Map<string, BrowserWindow>>()

export function childFrameName(main: WebContents, target: Electron.BaseWindow): string | undefined {
  for (const [name, child] of plainChildren.get(main) ?? []) if (child === target) return name
  return undefined
}

/**
 * 主窗界面请主进程露出它开的一扇子窗(界面画好了)。只认这扇主窗自己开的、还藏着的那扇;别的名字、别的主窗一律不动。
 */
export function registerAuxWindowShow(ipc: IpcMain): void {
  ipc.handle(AUX_WINDOW_FOCUS, async (event, frameName: unknown) => {
    if (typeof frameName !== 'string') throw new Error('aux-window:focus takes the window name')
    const children = plainChildren.get(event.sender)
    if (!children) return
    const target = frameName ? children.get(frameName) : BrowserWindow.fromWebContents(event.sender)
    if (!target || target.isDestroyed()) return
    if (target.isMinimized()) target.restore()
    // A pop-out not on screen yet comes up like one shown when drawn; the asking window itself (no name) just shows.
    if (frameName && !target.isVisible()) await reveal(target)
    else target.show()
    if (!target.isDestroyed()) target.focus()
  })
  ipc.handle(AUX_WINDOW_SHOW, (event, frameName: unknown) => {
    if (typeof frameName !== 'string') throw new Error('aux-window:show takes the window name')
    const child = plainChildren.get(event.sender)?.get(frameName)
    if (!child || child.isDestroyed() || child.isVisible()) return
    return reveal(child)
  })
  ipc.handle(AUX_WINDOW_HIDE, (event, frameName: unknown) => {
    if (typeof frameName !== 'string') throw new Error('aux-window:hide takes the window name')
    const child = plainChildren.get(event.sender)?.get(frameName)
    if (child) vanish(child)
  })
}

/** Longest a pop-out stays transparent waiting for its first frames on screen; past it, it shows as it is, with a warning. */
const REVEAL_FRAME_BOUND_MS = 500
const THREE_FRAMES = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))'

/**
 * @@@reveal-presented — a pop-out comes on screen with a frame drawn while it is visible, never with what it held hidden.
 * What the page draws while its window is hidden does not reach the window's surface (Windows, measured: the viewer's
 * picture and bar were final ~40 ms before show, and the window still came up white for 1-3 frames, then without its bar).
 * So the window shows transparent and turns opaque once three frames have begun in it: the first is the first frame of the
 * visible window, and it is on screen by the time the third begins (two frames left a white frame in 1 of 18 opens on a
 * Windows VM, three in 0 of 27). Only Windows was seen to lose hidden frames: macOS and Linux show the window as before.
 */
async function reveal(child: BrowserWindow): Promise<void> {
  if (process.platform !== 'win32') return void child.show()
  child.setOpacity(0)
  child.show()
  let bound: ReturnType<typeof setTimeout> | undefined
  const drawn = await Promise.race([
    child.webContents.executeJavaScript(THREE_FRAMES).then(() => true, () => false),
    new Promise<false>((resolve) => { bound = setTimeout(() => resolve(false), REVEAL_FRAME_BOUND_MS) }),
  ])
  clearTimeout(bound)
  if (!drawn) createLogger('aux-window').warn({ boundMs: REVEAL_FRAME_BOUND_MS }, 'Pop-out shown before it drew a frame on screen')
  if (!child.isDestroyed()) child.setOpacity(1)
}

/**
 * A pop-out leaving the screen goes at once: clear, then hidden (no system close fade), before the page in it is torn down.
 * Whoever closes it — the system (red light, Alt+F4) or the app — what is drawn in it is never seen half taken apart.
 */
function vanish(child: BrowserWindow): void {
  if (child.isDestroyed() || !child.isVisible()) return
  child.setOpacity(0)
  child.hide()
}

export function isOwnPage(target: string, current: string): boolean {
  try {
    const to = new URL(target)
    const at = new URL(current)
    return to.protocol === at.protocol && to.host === at.host
  } catch {
    return false
  }
}

/**
 * 主窗的 `window.open`:浮在网页上的那几层(构建角标、agent 的鼠标与小条)装进窗口里的层(window-layers.ts),
 * 咕咕子窗口放行(带上面的外观),其余一律交给系统浏览器(原来的行为)。
 * 主窗一重载 / 换页,子窗里画的东西就没了主人 —— 一并关掉,❌ 留一扇空白窗。
 */
export function attachAuxWindows(main: BrowserWindow, backgroundColor: () => string, special: readonly SpecialAuxWindow[] = []): void {
  const ownWindows = [...special]
  const children = new Set<BrowserWindow>()
  const specialChildren = new WeakSet<BrowserWindow>()
  serveWindowLayers(BUILD_TAG_WINDOW_NAME, {
    accepts: isBuildTagWindowName,
    options: () => windowLayerOptions({ enablePreferredSizeMode: true }),
    open: (host, _frameName, content) => openBuildTagLayer(host, content),
  })
  serveWindowLayers(HOST_LAYER_WINDOW_NAME, {
    accepts: isHostLayerWindowName,
    options: () => windowLayerOptions(),
    open: (host, _frameName, content) => openHostLayer(host, content),
  })
  main.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const layer = windowLayerResponse(main, url, frameName)
    if (layer) return layer
    if (isAuxWindowRequest(url, frameName)) {
      const own = ownWindows.find((entry) => entry.name === frameName)
      return { action: 'allow', overrideBrowserWindowOptions: own ? own.options(backgroundColor()) : auxWindowOptions(backgroundColor()) }
    }
    openOutside(url)
    return { action: 'deny' }
  })
  // 主窗自己也只在应用的页面里换页：拖进来的图(blob:,和应用同源;SVG 带着 image/svg+xml 时会在应用的源里跑脚本)、
  // 文件、没开新窗的链接，都换不了主帧;网页链接照样交给系统浏览器。写法同下面子窗那一句。
  main.webContents.on('will-navigate', (event, url) => {
    if (isOwnPage(url, main.webContents.getURL())) return
    event.preventDefault()
    openOutside(url)
  })
  main.webContents.on('did-create-window', (child, { frameName }) => {
    if (!frameName || !isAuxWindowRequest('about:blank', frameName)) return
    // The child inherits the shell's policy, and frames drawn into it (an html-render in a popped-out session) log here.
    reportShellCspViolations(child.webContents)
    children.add(child)
    child.on('closed', () => children.delete(child))
    const own = ownWindows.find((entry) => entry.name === frameName)
    if (own) {
      specialChildren.add(child)
      own.adopt(child)
    } else {
      attachTabHistorySwipe(child, main, frameName)
      let named = plainChildren.get(main.webContents)
      if (!named) plainChildren.set(main.webContents, (named = new Map()))
      const opened = named
      opened.set(frameName, child)
      child.on('closed', () => { if (opened.get(frameName) === child) opened.delete(frameName) })
      // Closed by the system: gone from the screen before its page unloads (the page's teardown runs in pagehide).
      child.on('close', () => vanish(child))
    }
    // Windows / Linux 的应用菜单挂在每扇窗上:主窗无边框看不见它,子窗用系统标题栏,就在标题栏下面多出一排英文
    // 「File Edit View Window」(2026-10-10 win-dev 实拍)。这扇窗不要菜单(Electron 文档:win.removeMenu 去掉单扇窗的菜单);
    // 顺带去掉它的快捷键 —— 「重新加载」会把这扇窗换成空白页,画在里面的那块跟着没了。
    if (process.platform !== 'darwin') child.removeMenu()
    // 子窗里点到的外链同主窗:交给系统浏览器。
    child.webContents.setWindowOpenHandler(({ url, frameName }) => {
      const layer = windowLayerResponse(child, url, frameName)
      if (layer) return layer
      openOutside(url)
      return { action: 'deny' }
    })
    // 这扇窗只装主窗画进来的界面,自己哪也不去:往里拖进一个文件、点到一条没开新窗的链接,❌ 让它整扇换成那一页
    // (换了页,画在里面的那块就没了,窗也跟着关);网页链接照样交给系统浏览器。
    child.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      openOutside(url)
    })
  })
  const closeAll = (): void => {
    for (const child of [...children]) if (!child.isDestroyed()) (specialChildren.has(child) ? child.destroy() : child.close())
  }
  main.webContents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) closeAll()
  })
  main.on('closed', closeAll)
}
