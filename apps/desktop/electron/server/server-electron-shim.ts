/**
 * 咕咕 server 的 `electron` 替身(product spec)。
 *
 * server 跑的是**桌面同一份主进程代码**(main.ts),只是没有窗口。它在无头任务宿主那份替身
 * (session/headless/electron-shim.ts)之上补齐主进程顶层会碰到的那一圈:
 *  - `ipcMain`:桌面给渲染进程注册的处理器在 server 上没有人调;这里只记下来(❌ 抛错 —— 无头任务宿主
 *    那份抛错是为了逼会话页走 getHostIpc,而 main.ts 顶层注册的是**给窗口**的处理器,server 没有窗口)。
 *  - `app`:单实例锁、命令行开关、协议注册这些「桌面壳」动作在 server 上是空操作。
 *  - `Tray`:没有托盘。
 */
import { EventEmitter } from 'node:events'
import { windowAppearance } from '../foundation/window-appearance'
import { environmentLanguages } from '../foundation/host-locale-store'
import { headless } from '../sessionpage/host-api/server-shim'
import { holdDirectory, holdsAnyDirectory, releaseHeldDirectories } from './server-account-instance-lock'

type Handler = (...args: unknown[]) => unknown

/** 记下 main.ts 注册的处理器。server 没有渲染进程,它们只供测试 / 以后的 AHP 适配层取用。 */
class ServerIpcMain {
  readonly handlers = new Map<string, Handler>()
  readonly listeners = new Map<string, Set<Handler>>()
  handle(channel: string, handler: Handler): void {
    this.handlers.set(channel, handler)
  }
  handleOnce(channel: string, handler: Handler): void {
    this.handlers.set(channel, handler)
  }
  removeHandler(channel: string): void {
    this.handlers.delete(channel)
  }
  on(channel: string, listener: Handler): this {
    let set = this.listeners.get(channel)
    if (!set) this.listeners.set(channel, (set = new Set()))
    set.add(listener)
    return this
  }
  once(channel: string, listener: Handler): this {
    return this.on(channel, listener)
  }
  off(channel: string, listener: Handler): this {
    this.listeners.get(channel)?.delete(listener)
    return this
  }
  removeListener(channel: string, listener: Handler): this {
    return this.off(channel, listener)
  }
  /** Main's own notice to its listeners (error-summary-consent-host.ts), as Electron's ipcMain is an EventEmitter. */
  emit(channel: string, ...args: unknown[]): boolean {
    const listeners = [...(this.listeners.get(channel) ?? [])]
    for (const listener of listeners) listener(...args)
    return listeners.length > 0
  }
  removeAllListeners(channel?: string): this {
    if (channel) this.listeners.delete(channel)
    else this.listeners.clear()
    return this
  }
}

export const ipcMain = new ServerIpcMain()

const headlessApp = headless.app as unknown as Record<string, unknown> & NodeJS.EventEmitter

/**
 * 同一个数据目录只允许一个 server。内核互斥覆盖归属核验、旧锁回收和持有期;
 * 数字 PID 文件保留给状态查询和旧版本,退出或崩溃后内核自动释放互斥。
 * 被 kill -9 之后不能让下一次启动永远起不来(见 CLAUDE.md 里那次 mkdir 目录锁的事故)。
 * 锁由本进程的锁表持有(@@@process-locks),会话数据开目录时问的是同一张表。
 */
function requestSingleInstanceLock(): boolean {
  return holdDirectory(headless.app.getPath('userData'))
}
/** The desktop account process takes its account's lock before it writes a grant there (server-entry.ts). */
export const holdAccountLock = (dataDir: string): boolean => holdDirectory(dataDir)

function releaseSingleInstanceLock(): void {
  releaseHeldDirectories()
}
process.on('exit', releaseSingleInstanceLock)

const serverAppExtras = {
  requestSingleInstanceLock,
  releaseSingleInstanceLock,
  hasSingleInstanceLock: (): boolean => holdsAnyDirectory(),
  setPath: (_name: string, _value: string): void => {},
  setName: (_name: string): void => {},
  setAppLogsPath: (target?: string): void => (headlessApp.setAppLogsPath as (t?: string) => void)(target),
  commandLine: {
    appendSwitch: (_name: string, _value?: string): void => {},
    appendArgument: (_value: string): void => {},
    hasSwitch: (_name: string): boolean => false,
    getSwitchValue: (_name: string): string => '',
  },
  setAsDefaultProtocolClient: (): boolean => false,
  removeAsDefaultProtocolClient: (): boolean => false,
  isDefaultProtocolClient: (): boolean => false,
  setAboutPanelOptions: (_options: unknown): void => {},
  setAppUserModelId: (_id: string): void => {},
  setBadgeCount: (_count?: number): boolean => false,
  // An account's process of the desktop speaks its window's language (foundation/window-appearance.ts).
  getPreferredSystemLanguages: (): string[] => {
    const window = windowAppearance()
    return window ? [window.locale] : environmentLanguages()
  },
  getLocale: (): string => process.env.LANG?.split('.')[0]?.replace('_', '-') ?? 'en-US',
  getSystemLocale: (): string => process.env.LANG?.split('.')[0]?.replace('_', '-') ?? 'en-US',
  dock: undefined,
  relaunch: (): void => {},
  exit: (code = 0): void => process.exit(code),
  getGPUFeatureStatus: (): Record<string, string> => ({}),
  isInApplicationsFolder: (): boolean => false,
  showAboutPanel: (): void => {},
}

export const app = new Proxy(headlessApp, {
  // Membership must include declared extras even when their value is undefined (no Dock on the server).
  has(target, key) {
    return key in serverAppExtras || Reflect.has(target, key)
  },
  get(target, key, receiver) {
    if (key in serverAppExtras) return serverAppExtras[key as keyof typeof serverAppExtras]
    const value = Reflect.get(target, key, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
}) as unknown as typeof headless.app & typeof serverAppExtras

/** 没有桌面会话:睡眠/唤醒/锁屏事件一律不发;空闲时间按 0 报(服务器永远「有人在」)。 */
class ServerPowerMonitor extends EventEmitter {
  getSystemIdleTime(): number {
    return 0
  }
  getSystemIdleState(_threshold: number): 'active' {
    return 'active'
  }
  isOnBatteryPower(): boolean {
    return false
  }
  get onBatteryPower(): boolean {
    return false
  }
}
export const powerMonitor = new ServerPowerMonitor()

const powerSaveBlocker = {
  start: (_type: string): number => 0,
  stop: (_id: number): void => {},
  isStarted: (_id: number): boolean => false,
}

export const screen = Object.assign(new EventEmitter(), {
  getPrimaryDisplay: () => ({ id: 0, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
  getAllDisplays: () => [],
  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  getDisplayNearestPoint: () => ({ id: 0, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
})

const systemPreferences = Object.assign(new EventEmitter(), {
  getMediaAccessStatus: (_type: string): string => 'not-determined',
  askForMediaAccess: async (_type: string): Promise<boolean> => false,
  isTrustedAccessibilityClient: (_prompt: boolean): boolean => false,
  getUserDefault: (_key: string, _type: string): undefined => undefined,
  isDarkMode: (): boolean => false,
})

const globalShortcut = {
  register: (_accelerator: string, _callback: () => void): boolean => false,
  unregister: (_accelerator: string): void => {},
  unregisterAll: (): void => {},
  isRegistered: (_accelerator: string): boolean => false,
}

const crashReporter = {
  start: (_options: unknown): void => {},
  addExtraParameter: (_key: string, _value: string): void => {},
}

export class Tray {
  constructor(_icon?: unknown) {}
  setToolTip(_text: string): void {}
  setTitle(_text: string): void {}
  setImage(_image: unknown): void {}
  setContextMenu(_menu: unknown): void {}
  on(_event: string, _listener: Handler): this {
    return this
  }
  destroy(): void {}
  isDestroyed(): boolean {
    return false
  }
}

export const {
  shell,
  clipboard,
  dialog,
  Menu,
  Notification,
  nativeTheme,
  nativeImage,
  safeStorage,
  session,
  webContents,
  BrowserWindow,
  protocol,
  net,
  MessageChannelMain,
  autoUpdater,
  ClipboardItem,
} = headless

const shim = {
  ...headless.default,
  app,
  ipcMain,
  Tray,
  powerMonitor,
  powerSaveBlocker,
  screen,
  systemPreferences,
  globalShortcut,
  crashReporter,
}

export default shim
