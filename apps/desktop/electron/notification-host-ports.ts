import type { BrowserWindow } from 'electron'
import { MAIN_UI_EVENTS } from '../shared/main-ui-events'
import {
  showAppNotification as showAppNotificationWith,
  type AppNotification,
  type ShowAppNotificationResult,
} from './app-notification-host'

type DesktopNotificationPorts = Omit<Parameters<typeof showAppNotificationWith>[1], 'clickNotification'> & {
  getMainWindow: () => Pick<BrowserWindow, 'show' | 'focus'> | null | undefined
  sendUiEvent: (event: typeof MAIN_UI_EVENTS.notificationClicked, payload: { chatId: string | null }) => void
}

export function createDesktopNotificationPorts({
  getMainWindow,
  notificationGate,
  isTestMode,
  notificationLogger,
  sendUiEvent,
}: DesktopNotificationPorts) {
  function clickNotification(notification: AppNotification): void {
    getMainWindow()?.show()
    getMainWindow()?.focus()
    sendUiEvent(MAIN_UI_EVENTS.notificationClicked, { chatId: notification.chatId })
  }

  function showAppNotification(params: unknown): Promise<ShowAppNotificationResult> {
    return showAppNotificationWith(params, {
      notificationGate,
      isTestMode,
      clickNotification,
      notificationLogger,
    })
  }

  return { showAppNotification }
}
