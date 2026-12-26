/**
 * 无头任务宿主(headless task host)的 `electron` 替身模块。
 * 宿主复用 session/main 的原代码,构建时用 Vite 别名把 `electron` 指到这里;
 * 进程仍以 ELECTRON_RUN_AS_NODE=1 跑 Electron 二进制,原生模块因此保持 Electron 的 ABI。
 * ipcMain / MessageChannelMain 故意抛错:无头模式的 IPC 必须走注入的 getHostIpc() 抽象。
 */
import { fork, spawn, windowsSystemProgram } from '@gugu/core/local/childProcess'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSharedUserDataPointer } from '../../foundation/shared-user-data'
import { isAccountSessionDir } from '../../../shared/session-layout'
import { deviceKind } from '../../../shared/device-kind'
import { launcherFact } from '../../../shared/launcher-facts'
import { dataPath } from '@gugu/core/local/state/localData'

let cachedUserData: string | null = null
/** 上一次解析走的是哪条分支 —— 供启动时打一行,「为什么还是两份数据」才查得出来。 */
let userDataOrigin = 'unresolved'

/**
 * @@@5080 无头宿主的数据目录,三级:
 *   ① `GUGU_TASK_HOST_USER_DATA` —— 显式指定最大,e2e / 隔离实例靠它。
 *   ② 桌面壳留下的指针 —— **同一台机器上两个宿主看同一份会话**(owner 要的「只是换个视窗」)。
 *   ③ `~/.gugu-task-host` —— 这台机器上没装过桌面壳时的独立目录,老行为。
 *
 * ⚠️ ❌ 不去推算 Electron 的默认 userData:那个值取自 `productName`(中文「咕咕」)、打包后可能被改、
 * 还能被 `--user-data-dir` 覆盖。推算错的样子是**静默的** —— 指到另一个空目录,页面一切正常,
 * 只是「还是两份数据」,与没改逐字节相同。所以只读桌面壳写下来的真值。
 */
function userDataDir(): string {
  if (cachedUserData === null) {
    let dir: string
    const configured = process.env.GUGU_TASK_HOST_USER_DATA?.trim()
    if (configured) {
      dir = configured
      userDataOrigin = 'GUGU_TASK_HOST_USER_DATA'
    } else {
      const shared = readSharedUserDataPointer()
      if (shared) {
        dir = shared
        userDataOrigin = 'desktop-pointer'
      } else {
        dir = path.join(os.homedir(), '.gugu-task-host')
        userDataOrigin = 'standalone-default'
      }
    }
    // A process serving a desktop account writes only in that account's directory, and only once the window made it
    // (session-data-dir.ts makeAccountDirectory); it never makes it, nor writes in another account's. Kept only once
    // judged, so no later caller gets a directory that was refused.
    const served = process.env.GUGU_SERVER_ACCOUNT
    if (served && deviceKind() === 'desktop') {
      if (!isAccountSessionDir(path.resolve(dir), served)) throw new Error(`A process serving ${served} runs in that account's directory, not ${dir}`)
      if (!fs.existsSync(dir)) throw new Error(`The account's directory ${dir} was not made by the window; a process serving it never makes it`)
    } else fs.mkdirSync(dir, { recursive: true })
    cachedUserData = dir
  }
  return cachedUserData
}

/** 解析结果 + 走的哪条分支。启动时打出来,❌ 别让「和桌面版共不共库」变成一件要靠猜的事。 */
export function resolvedUserData(): { path: string; origin: string } {
  return { path: userDataDir(), origin: userDataOrigin }
}

type AppMetric = {
  pid: number
  type: string
  cpu: { percentCPUUsage: number; idleWakeupsPerSecond: number }
  memory: { workingSetSize: number; peakWorkingSetSize: number }
}

class HeadlessApp extends EventEmitter {
  get isPackaged(): boolean {
    const packaged = launcherFact('GUGU_TASK_HOST_PACKAGED')
    if (packaged !== '0' && packaged !== '1') throw new Error(`GUGU_TASK_HOST_PACKAGED must be 0 or 1, got ${packaged}`)
    return packaged === '1'
  }
  private logsPath: string | null = null
  // file-logger 只在 app.setAppLogsPath 存在时才初始化文件落点;替身缺它 → 无头宿主的结构化日志
  // 静默丢失(2026-09-04 排"反复重连"时发现:连接建立/关闭一条都没落)。默认 <userData>/logs。
  setAppLogsPath(target?: string): void {
    const resolved = target ? path.resolve(target) : dataPath(userDataDir(), 'logs')
    fs.mkdirSync(resolved, { recursive: true })
    this.logsPath = resolved
  }
  getPath(name: string): string {
    const root = userDataDir()
    const known: Record<string, string> = {
      logs: this.logsPath ?? path.join(root, 'logs'),
      appData: path.dirname(root),
      temp: os.tmpdir(),
      home: os.homedir()
    }
    return known[name] ?? root
  }
  getVersion = (): string => launcherFact('GUGU_TASK_HOST_VERSION')
  getName = (): string => 'gugu-task-host'
  // No desktop here, so no default browser: the empty name is what the cookie import reads as "none recognised".
  getApplicationNameForProtocol = (_url: string): string => ''
  getAppPath = (): string => launcherFact('GUGU_TASK_HOST_APP_PATH')
  getAppMetrics(): AppMetric[] {
    const rss = Math.round(process.memoryUsage().rss / 1024)
    const cpu = { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }
    const memory = { workingSetSize: rss, peakWorkingSetSize: rss }
    return [{ pid: process.pid, type: 'Browser', cpu, memory }]
  }
  focus = (_options?: unknown): void => {}
  isReady = (): boolean => true
  whenReady = (): Promise<void> => Promise.resolve()
  quit(): void {
    this.emit('will-quit')
    process.exit(0)
  }
}

export const app = new HeadlessApp()

let cachedKey: Buffer | null = null

/**
 * @@@host-secret-key - Every account process, a server's and the desktop's, keeps the key its own sign-in is encrypted
 * with in its own directory (`task-host-secret.key`, 0600), as the agents' tokens beside it are kept: no system keychain
 * is asked, so an account runs on any computer, a Linux one without a keyring or offline included. The person's secrets
 * are another matter: a server's use this key too, the desktop's are sealed by the system (foundation/secrets/window-keys.ts).
 */
function secretKey(): Buffer {
  if (cachedKey !== null) return cachedKey
  const keyPath = dataPath(userDataDir(), 'task-host-secret.key')
  if (fs.existsSync(keyPath)) {
    cachedKey = fs.readFileSync(keyPath)
  } else {
    cachedKey = randomBytes(32)
    fs.writeFileSync(keyPath, cachedKey, { mode: 0o600 })
  }
  return cachedKey
}

/** 密文布局:12 字节 iv | 16 字节 auth tag | 密文本体 */
export const safeStorage = {
  isEncryptionAvailable: (): boolean => true,
  getSelectedStorageBackend: (): string => 'gugu_session_host_file_key',
  encryptString(plainText: string): Buffer {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', secretKey(), iv)
    const body = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  },
  decryptString(encrypted: Buffer): string {
    const decipher = createDecipheriv('aes-256-gcm', secretKey(), encrypted.subarray(0, 12))
    decipher.setAuthTag(encrypted.subarray(12, 28))
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(
      'utf8'
    )
  }
}

// @@@windows-url - `cmd /c start` ends a command at `&`, so an address with query parameters reached the browser cut at
// the first one. rundll32 takes an address whole; files and folders (a drive letter is not a scheme) still use `start`.
const hasUrlScheme = (target: string): boolean => /^[a-z][a-z0-9+.-]+:/i.test(target)

function openWithPlatformOpener(target: string): void {
  const [command, args] =
    process.platform === 'darwin'
      ? (['open', [target]] as const)
      : process.platform !== 'win32'
        ? (['xdg-open', [target]] as const)
        : hasUrlScheme(target)
          ? ([windowsSystemProgram('rundll32.exe'), ['url.dll,FileProtocolHandler', target]] as const)
          : (['cmd', ['/c', 'start', '', target]] as const)
  // 用系统默认程序打开:起的是要人看见的那个程序。
  const child = spawn(command, [...args], { detached: true, stdio: 'ignore', windowsHide: false })
  // 打不开(如无 xdg-open)只记日志:未监听的 'error' 事件会把整个宿主进程打死。
  child.on('error', (error) =>
    process.stderr.write(`[headless] opener failed ${command}: ${String(error)}\n`)
  )
  child.unref()
}

export const shell = {
  async openExternal(url: string): Promise<void> {
    openWithPlatformOpener(url)
  },
  async openPath(target: string): Promise<string> {
    openWithPlatformOpener(target)
    return ''
  },
  showItemInFolder: (target: string): void => openWithPlatformOpener(path.dirname(target))
}

type HeadlessNativeImage = {
  toPNG: () => Buffer
  toJPEG: () => Buffer
  isEmpty: () => boolean
  getSize: () => { width: number; height: number }
  toDataURL: () => string
  resize: (options: { width?: number; height?: number; quality?: string }) => HeadlessNativeImage
}

// @@@no-decoder - a server has no image decoder, so every image it reads is empty, as Electron says of bytes it cannot
// decode. Each caller then takes its own "cannot decode" branch: Electron's preview drawer rejects (a server draws its
// previews with sharp, and App icons too: extension-icon.ts), a dropped HEIC is refused. ❌ Hand the input back from toPNG/toJPEG: callers treat those
// bytes as this process's encoding (a 1.6 MB PNG went up as its own "560 px preview").
function emptyImage(): HeadlessNativeImage {
  return {
    toPNG: () => Buffer.alloc(0),
    toJPEG: () => Buffer.alloc(0),
    isEmpty: () => true,
    getSize: () => ({ width: 0, height: 0 }),
    toDataURL: () => '',
    resize: () => emptyImage()
  }
}

export const nativeImage = {
  createFromBuffer: (_buffer: Buffer): HeadlessNativeImage => emptyImage(),
  createEmpty: (): HeadlessNativeImage => emptyImage()
}

let clipboardText = ''

export const clipboard = {
  writeText: async (text: string): Promise<void> => {
    clipboardText = text
  },
  readText: (): string => clipboardText,
  read: async (): Promise<never[]> => [],
  readImage: (): HeadlessNativeImage => nativeImage.createEmpty(),
  write: async (_items: unknown[]): Promise<never> => {
    throw new Error('This host has no system clipboard to put a picture on')
  },
  availableFormats: (): string[] => []
}

class HeadlessNativeTheme extends EventEmitter {
  readonly shouldUseDarkColors = false
  readonly shouldUseHighContrastColors = false
  themeSource: 'system' | 'light' | 'dark' = 'system'
}

export const nativeTheme = new HeadlessNativeTheme()

type HeadlessNotificationOptions = { title?: string; body?: string; silent?: boolean }

export class Notification {
  static isSupported = (): boolean => false
  readonly options: HeadlessNotificationOptions
  constructor(options: HeadlessNotificationOptions = {}) {
    this.options = options
  }
  show(): void {}
  close(): void {}
  on(_event: string, _listener: (...args: unknown[]) => void): this {
    return this
  }
}

type OpenDialogResult = { canceled: boolean; filePaths: string[] }
type SaveDialogResult = { canceled: boolean; filePath: string | undefined }
type MessageBoxResult = { response: number; checkboxChecked: boolean }

export const dialog = {
  showOpenDialog: async (): Promise<OpenDialogResult> => ({ canceled: true, filePaths: [] }),
  showSaveDialog: async (): Promise<SaveDialogResult> => ({ canceled: true, filePath: undefined }),
  showMessageBox: async (): Promise<MessageBoxResult> => ({ response: 0, checkboxChecked: false }),
  showErrorBox: (_title: string, _content: string): void => {}
}

type HeadlessMenu = { popup: () => void; closePopup: () => void; items: never[] }

export class Menu {
  static setApplicationMenu = (_menu: unknown): void => {}
  static getApplicationMenu = (): null => null
  static buildFromTemplate = (_template: unknown): HeadlessMenu => ({
    popup: () => {},
    closePopup: () => {},
    items: []
  })
}

function createSessionStub() {
  return {
    protocol: {
      isProtocolHandled: (_scheme: string): boolean => false,
      handle: (_scheme: string, _handler: unknown): void => {},
      unhandle: (_scheme: string): void => {}
    },
    clearCache: async (): Promise<void> => {},
    // 无头宿主没有 Chromium 的代理配置:它的代理只能是环境变量,本来就在 process.env 里(egress/harness-proxy.ts);
    // egress 的 Node 后端也逐次读取这份环境。
    resolveProxy: async (_url: string): Promise<string> => 'DIRECT',
    clearStorageData: async (_options?: unknown): Promise<void> => {},
    clearData: async (_options?: unknown): Promise<void> => {},
    setUserAgent: (_userAgent: string): void => {},
    getUserAgent: (): string => 'gugu-task-host',
    setPermissionRequestHandler: (_handler: unknown): void => {},
    setPermissionCheckHandler: (_handler: unknown): void => {},
    webRequest: {
      // No web page loads headless, so these hooks never fire; main still installs them (the preview protocol at boot).
      onBeforeRequest: (_filterOrListener?: unknown, _listener?: unknown): void => {},
      onBeforeSendHeaders: (_filterOrListener?: unknown, _listener?: unknown): void => {},
      onHeadersReceived: (_filterOrListener?: unknown, _listener?: unknown): void => {},
      onCompleted: (_filterOrListener?: unknown, _listener?: unknown): void => {},
      onErrorOccurred: (_filterOrListener?: unknown, _listener?: unknown): void => {}
    },
    getAllExtensions: (): never[] => [],
    loadExtension: async (_path: string, _options?: unknown): Promise<never> => {
      throw new Error('extensions are unavailable in the headless session host')
    },
    removeExtension: (_id: string): void => {}
  }
}

type HeadlessSession = ReturnType<typeof createSessionStub>

const partitionedSessions = new Map<string, HeadlessSession>()

export const session = {
  defaultSession: createSessionStub(),
  fromPartition(partition: string): HeadlessSession {
    let existing = partitionedSessions.get(partition)
    if (existing === undefined) {
      existing = createSessionStub()
      partitionedSessions.set(partition, existing)
    }
    return existing
  }
}

export const webContents = {
  fromId: (_id: number): undefined => undefined,
  getAllWebContents: (): never[] => [],
  getFocusedWebContents: (): null => null
}

export class BrowserWindow {
  constructor(_options?: unknown) {
    throw new Error('BrowserWindow is unavailable in the headless session host')
  }
  static getAllWindows = (): never[] => []
  static getFocusedWindow = (): null => null
  static fromWebContents = (_contents: unknown): null => null
}

export const protocol = {
  registerSchemesAsPrivileged: (_schemes: unknown): void => {},
  handle: (_scheme: string, _handler: unknown): void => {},
  unhandle: (_scheme: string): void => {},
  isProtocolHandled: (_scheme: string): boolean => false
}

export const net = {
  // A headless host has no Chromium: its network is the runtime's own (proxies come from its environment).
  fetch: (...args: Parameters<typeof globalThis.fetch>): Promise<Response> =>
    // eslint-disable-next-line no-restricted-properties -- this IS the runtime fetch net.fetch stands for here
    globalThis.fetch(...args),
  request: (_options: unknown): never => {
    throw new Error('net.request is unavailable in the headless session host — use net.fetch()')
  },
  // The reading Chromium takes on Linux, from the runtime: online while some interface that is not loopback or link-local
  // has an address. Like Electron's, a judgement only (file reads ask it after a request failed, @@@offline-now).
  isOnline: (): boolean => Object.values(os.networkInterfaces()).some(addresses => addresses?.some(address =>
    !address.internal && !/^(fe80:|169\.254\.)/i.test(address.address)))
}

function ipcMainUnavailable(): never {
  throw new Error('[headless] electron.ipcMain reached — route through getHostIpc()')
}

export const ipcMain = {
  handle: ipcMainUnavailable,
  on: ipcMainUnavailable,
  once: ipcMainUnavailable,
  off: ipcMainUnavailable,
  removeHandler: ipcMainUnavailable,
  removeListener: ipcMainUnavailable,
  emit: ipcMainUnavailable
}

export class MessageChannelMain {
  constructor() {
    throw new Error(
      '[headless] electron.MessageChannelMain reached — use getHostIpc().createMessageChannel()'
    )
  }
}

// electron-updater 在模块加载时就 new MacUpdater → 取 electron.autoUpdater 并 .on('error')。
// 无头宿主没有更新这回事:给一个不会触发任何事件的空更新器。
class HeadlessAutoUpdater extends EventEmitter {
  setFeedURL(): void {}
  getFeedURL(): string {
    return ''
  }
  checkForUpdates(): void {}
  quitAndInstall(): void {}
}
export const autoUpdater = new HeadlessAutoUpdater()

// Electron 44 的 clipboard.write 走 W3C ClipboardItem;无头下剪贴板只是内存桩,这里只要形状。
export class ClipboardItem {
  readonly types: string[]
  constructor(private readonly items: Record<string, unknown>) {
    this.types = Object.keys(items)
  }
  async getType(type: string): Promise<unknown> {
    return this.items[type]
  }
}

/** A plain Node host holds no Chromium descriptors, so its workers stay ordinary forks behind the same API. */
export const utilityProcess = {
  fork(entry: string, args: string[] = [], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    const child = fork(entry, args, { ...options, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' })
    return Object.assign(child, { postMessage: (message: unknown) => child.send(message as never) })
  },
}

const shim = {
  app,
  utilityProcess,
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
  ipcMain,
  MessageChannelMain,
  autoUpdater,
  ClipboardItem
}

export default shim
