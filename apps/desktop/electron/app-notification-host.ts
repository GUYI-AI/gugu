// The app notification host, split out of main.ts: the banner the renderer asks for over notifications:show (the
// title check, the notification gate, test mode, the click route) and the reader that waits for the system's verdict
// on it (shown, rejected with the system's reason, or unknown after a timeout). main.ts keeps showAppNotification as
// a function declaration that hands its consts and clickNotification in on every call, because main.ts passes it to
// registerClipboardNotificationIpcHandlers before its own line.
import { Notification, type BrowserWindow } from 'electron'
import { hostCopy } from './host-locale-store'
import type { createLogger } from './lib/logger'
import {
  NOTIFICATION_BUS_NAME,
  PROBE_TIMEOUT_MS,
  createNotificationGate,
  probeBusNameHasOwner,
  resolveSessionBusPath,
} from './linux-notification-service'

/**
 * @@@5641 通知可用性的门。Linux 上先异步确认 `org.freedesktop.Notifications` 真的有属主,
 * 确认通过才允许调 `Notification.isSupported()` —— 后者是同步调用,服务不在线时会把主进程
 * 主线程冻住最长 120 秒。根因、真机读数与不这么做的理由见 linux-notification-service.ts。
 */
export function createDesktopNotificationGate(notificationLogger: ReturnType<typeof createLogger>): ReturnType<typeof createNotificationGate> {
  return createNotificationGate({
    platform: process.platform,
    isSupported: () => Notification.isSupported(),
    probe: async () => {
      const uid = process.getuid?.()
      if (uid === undefined) throw new Error('当前平台没有 uid,无法做 D-Bus EXTERNAL 认证')
      const socketPath = resolveSessionBusPath(process.env.DBUS_SESSION_BUS_ADDRESS, uid)
      if (socketPath === null) throw new Error('解析不出会话总线地址')
      return probeBusNameHasOwner({ name: NOTIFICATION_BUS_NAME, socketPath, uid, timeoutMs: PROBE_TIMEOUT_MS })
    },
    onUnavailable: (reason) =>
      notificationLogger.warn({ reason }, `[notification] 系统通知服务不可用,本次跳过: ${reason}`),
  })
}

export type AppNotification = {
  title: string
  body: string
  chatId: string | null
  createdAt: string
  displayed: boolean
}

export type ShowAppNotificationResult = {
  success: boolean
  displayed: boolean
  unsupported?: boolean
  error?: string
}

interface AppNotificationHostDeps {
  /** main.ts's notificationGate, a const declared before showAppNotification can be called. */
  notificationGate: ReturnType<typeof createNotificationGate>
  /** main.ts's IS_TEST_MODE. */
  isTestMode: boolean
  /** main.ts's clickNotification: brings the main window up and tells the renderer which chat was clicked. */
  clickNotification: (notification: AppNotification) => void
  /** main.ts's notificationLogger (scope 'notification'). */
  notificationLogger: ReturnType<typeof createLogger>
}

/**
 * @@@5301 等系统给出真的结论,而不是「我调用了 show() 就算弹了」。
 *
 * macOS 从 Electron 42 起走 UNNotification:`show()` 只是把请求交给系统,系统可能当场拒掉
 * (未签名、未授权……),这时 Electron 发的是 `failed`,并带着系统给的原因;成功入列才发 `show`。
 * 原来的代码在 `.show()` 之后无条件写 `displayed = true` —— 那是个**假读数**:通知没弹时,
 * 产品这一侧一个字都说不出来(owner 2026-09-09:「现在失败都不知道失败在那」)。
 *
 * ⚠️ `shown` 只代表**系统收下了这条请求**,不等于用户眼前真的出现了横幅 —— 提醒样式是「无」时,
 * 它会被直接归档进通知中心,而这一层 Electron 读不到。所以 ❌ 不要把 `shown` 讲成「用户看见了」。
 */
const NOTIFICATION_OUTCOME_TIMEOUT_MS = 5000

type NotificationOutcome =
  | { outcome: 'shown' }
  | { outcome: 'rejected'; error: string }
  | { outcome: 'unknown' }

function awaitNotificationOutcome(notification: Notification): Promise<NotificationOutcome> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (result: NotificationOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    // 超时不叫成功也不叫失败:这条路上没有第三个事件,读不到就如实说读不到。
    const timer = setTimeout(() => settle({ outcome: 'unknown' }), NOTIFICATION_OUTCOME_TIMEOUT_MS)
    notification.once('show', () => settle({ outcome: 'shown' }))
    notification.once('failed', (_event, error) => settle({ outcome: 'rejected', error: String(error) }))
    notification.show()
  })
}

export async function showAppNotification(params: unknown, deps: AppNotificationHostDeps): Promise<ShowAppNotificationResult> {
  const { notificationGate, isTestMode, clickNotification, notificationLogger } = deps
  const input = params as { title?: unknown; body?: unknown; chatId?: unknown; silent?: unknown } | null
  if (typeof input?.title !== 'string' || input.title.trim().length === 0) {
    throw new Error('Notification title is required')
  }

  const payload: AppNotification = {
    title: input.title.trim(),
    body: typeof input.body === 'string' ? input.body : '',
    chatId: typeof input.chatId === 'string' && input.chatId.length > 0 ? input.chatId : null,
    createdAt: new Date().toISOString(),
    displayed: false
  }
  if (!(await notificationGate.usable())) {
    return { success: true, displayed: false, unsupported: true }
  }
  if (isTestMode) {
    return { success: true, displayed: false }
  }

  // @@@5301 提示音开关。从前不传 `silent`,走操作系统默认 = 一律响,用户在 app 里关不掉。
  // 缺省仍是响(`silent: false`),只有渲染层显式说了静音才静音。
  const notification = new Notification({
    title: payload.title,
    body: payload.body,
    silent: input.silent === true
  })
  notification.on('click', () => clickNotification(payload))
  const result = await awaitNotificationOutcome(notification)
  if (result.outcome === 'rejected') {
    notificationLogger.warn(
      { title: payload.title, error: result.error },
      `[notification] 系统拒绝显示: ${result.error}`
    )
    return { success: false, displayed: false, error: result.error }
  }
  payload.displayed = result.outcome === 'shown'
  return { success: true, displayed: payload.displayed }
}


interface NativeAppNotificationDeps {
  notificationGate: ReturnType<typeof createNotificationGate>
  isTestMode: boolean
  notificationLogger: ReturnType<typeof createLogger>
  readonly mainWindow: BrowserWindow | null
  readAppState: () => Record<string, unknown>
  writeAppState: (state: Record<string, unknown>) => void
  reportAuthExpired: (message: string) => void
}

export function createNativeAppNotifications(deps: NativeAppNotificationDeps) {
  const { notificationGate, isTestMode, notificationLogger, readAppState, writeAppState, reportAuthExpired } = deps

  async function maybeShowCloseToTrayHint(): Promise<void> {
    if (isTestMode || !(await notificationGate.usable())) return
    const state = readAppState()
    if (state.closeToTrayHintShown === true) return
    const message = hostCopy().notifications.closeToTray
    const hint = new Notification({
      title: message.title,
      body: message.body,
    })
    // @@@5301 系统拒了要留痕。❌ 别再 fire-and-forget —— 这条不弹时以前连日志都没有。
    hint.once('failed', (_event, error) => {
      notificationLogger.warn({ error: String(error) }, `[notification] close-to-tray 提示被系统拒绝: ${error}`)
    })
    hint.show()
    writeAppState({ ...state, closeToTrayHintShown: true })
  }

  // The device runtime host raises this once when its account auth expires.
  async function showAuthExpiredNotification(message: string): Promise<void> {
    reportAuthExpired(message)
    if (isTestMode || !(await notificationGate.usable())) return
    const copy = hostCopy().notifications.authExpired
    const notification = new Notification({
      title: copy.title,
      body: copy.body,
    })
    notification.once('failed', (_event, error) => {
      notificationLogger.warn({ error: String(error) }, `[notification] 登录过期提示被系统拒绝: ${error}`)
    })
    notification.show()
  }

  function notifyPasswordVault(title: string, body: string): void {
    if (isTestMode || deps.mainWindow?.isFocused()) return
    void notificationGate.usable().then(usable => {
      if (!usable) return
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
          deps.mainWindow.show()
          deps.mainWindow.focus()
        }
      })
      notification.once('failed', (_event, error) => {
        notificationLogger.warn({ error: String(error) }, `[notification] 密码设备提示被系统拒绝: ${error}`)
      })
      notification.show()
    })
  }

  return { maybeShowCloseToTrayHint, showAuthExpiredNotification, notifyPasswordVault }
}
