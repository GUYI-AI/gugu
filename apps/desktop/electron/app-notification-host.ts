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

// @@@5641 Probe Linux D-Bus first: isSupported() can block main while the notification daemon is absent.
// @@@5641 Confirm the Linux notification service asynchronously. Notification.isSupported can freeze the main thread for up to 120 s while the service is offline.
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

type ShowAppNotificationResult = {
  success: boolean
  displayed: boolean
  unsupported?: boolean
  error?: string
}

interface AppNotificationHostDeps {
  notificationGate: ReturnType<typeof createNotificationGate>
  isTestMode: boolean
  clickNotification: (notification: AppNotification) => void
  notificationLogger: ReturnType<typeof createLogger>
}

// @@@5301 On Electron 42+ macOS hands notifications to UNNotification. Calling show() can still produce failed
// (e.g. an unsigned app or denied permission). The show event confirms OS acceptance, not an on-screen banner.
const NOTIFICATION_OUTCOME_TIMEOUT_MS = 5000

type NotificationOutcome = { shown: boolean; error?: string }

function awaitNotificationOutcome(notification: Notification): Promise<NotificationOutcome> {
  return new Promise((resolve) => {
    const settle = (result: NotificationOutcome): void => {
      clearTimeout(timer)
      resolve(result)
    }
    // If neither OS event arrives, report no confirmed display without inventing a rejection.
    const timer = setTimeout(() => settle({ shown: false }), NOTIFICATION_OUTCOME_TIMEOUT_MS)
    notification.once('show', () => settle({ shown: true }))
    notification.once('failed', (_event, error) => settle({ shown: false, error: String(error) }))
    notification.show()
  })
}

export async function showAppNotification(params: unknown, deps: AppNotificationHostDeps): Promise<ShowAppNotificationResult> {
  const { notificationGate, isTestMode, clickNotification, notificationLogger } = deps
  const input = params as { title?: unknown; body?: unknown; chatId?: unknown; silent?: unknown; replaces?: unknown } | null
  if (typeof input?.title !== 'string' || !input.title.trim()) throw new Error('Notification title is required')

  const payload: AppNotification = {
    title: input.title.trim(),
    body: typeof input.body === 'string' ? input.body : '',
    chatId: typeof input.chatId === 'string' && input.chatId.length > 0 ? input.chatId : null,
    createdAt: new Date().toISOString(),
    displayed: false
  }
  if (!(await notificationGate.usable())) return { success: true, displayed: false, unsupported: true }
  if (isTestMode) return { success: true, displayed: false }

  // @@@5301 Omitting silent used to let the OS play a sound even when the person turned it off in the app.
  // `replaces`: macOS and Windows put a banner in the place of the earlier one with the same id; Linux ignores it.
  const notification = new Notification({ title: payload.title, body: payload.body, silent: input.silent === true,
    ...(typeof input.replaces === 'string' && input.replaces ? { id: input.replaces } : {}) })
  notification.on('click', () => clickNotification(payload))
  const result = await awaitNotificationOutcome(notification)
  if (result.error !== undefined) {
    notificationLogger.warn(
      { title: payload.title, error: result.error },
      `[notification] 系统拒绝显示: ${result.error}`
    )
    return { success: false, displayed: false, error: result.error }
  }
  payload.displayed = result.shown
  return { success: true, displayed: payload.displayed }
}


interface NativeAppNotificationDeps extends Omit<AppNotificationHostDeps, 'clickNotification'> {
  state: Readonly<{ mainWindow: BrowserWindow | null }>
  readAppState: () => Record<string, unknown>
  writeAppState: (state: Record<string, unknown>) => void
  reportAuthExpired: (message: string) => void
  notifyClicked: (chatId: AppNotification['chatId']) => void
}

export function createNativeAppNotifications(deps: NativeAppNotificationDeps) {
  const { notificationGate, isTestMode, notificationLogger, readAppState, writeAppState, reportAuthExpired } = deps

  function showNative({ title, body }: { title: string; body: string }, label: string, click?: () => void): void {
    const notification = new Notification({ title, body })
    if (click) notification.on('click', click)
    // @@@5301 Keep the OS rejection reason. A fire-and-forget call used to leave no trace when nothing appeared.
    notification.once('failed', (_event, error) => {
      notificationLogger.warn({ error: String(error) }, `[notification] ${label}提示被系统拒绝: ${error}`)
    })
    notification.show()
  }

  // @@@close-to-tray-hint A close hides the window instead of quitting. Without a hint users thought it vanished.
  // Persist the first notification in app-state.json so repeat closes stay quiet.
  async function maybeShowCloseToTrayHint(): Promise<void> {
    if (isTestMode || !(await notificationGate.usable())) return
    const state = readAppState()
    if (state.closeToTrayHintShown === true) return
    const { title, body, macBody } = hostCopy().notifications.closeToTray
    showNative({ title, body: process.platform === 'darwin' ? macBody : body }, 'close-to-tray ')
    writeAppState({ ...state, closeToTrayHintShown: true })
  }

  async function showAuthExpiredNotification(message: string): Promise<void> {
    reportAuthExpired(message)
    if (isTestMode || !(await notificationGate.usable())) return
    showNative(hostCopy().notifications.authExpired, '登录过期')
  }

  function notifyPasswordVault(title: string, body: string): void {
    if (isTestMode || deps.state.mainWindow?.isFocused()) return
    void notificationGate.usable().then(usable => {
      if (!usable) return
      showNative({ title, body }, '密码设备', () => {
        if (deps.state.mainWindow && !deps.state.mainWindow.isDestroyed()) {
          deps.state.mainWindow.show()
          deps.state.mainWindow.focus()
        }
      })
    })
  }

  const showNotification = (params: unknown) => showAppNotification(params, {
    notificationGate, isTestMode, notificationLogger,
    clickNotification: ({ chatId }) => {
      deps.state.mainWindow?.show()
      deps.state.mainWindow?.focus()
      deps.notifyClicked(chatId)
    },
  })
  return { maybeShowCloseToTrayHint, showAuthExpiredNotification, notifyPasswordVault, showNotification }
}
