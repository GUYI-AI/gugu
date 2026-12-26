import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { platform } from '../../platform'
import { dismissNotice, notify } from '../notices'
import {
  ANDROID_NOTIFICATION_PROBLEM_COPY, androidNotificationProblem, openAndroidNotificationSettings,
} from '../notificationDiagnostics'
import { useDevicePreferences } from '../devicePreferences'
import { rendererLogger } from '../log'
import { useAppActive } from '../onScreenChat'
import { useLocale } from '@/i18n/useLocale'

const NOTICE_KEY = 'android-chat-notification-settings'

export function useAndroidNotificationReminder(active: boolean): void {
  const { t } = useTranslation('main')
  const settings = useDevicePreferences()
  const foreground = useAppActive()
  const previous = useRef<string | null>(null)
  const { resolvedLocale } = useLocale()

  // Category names follow the app's language. Again on each return: a service may have made one since.
  useEffect(() => {
    if (!foreground) return
    void platform.androidNotificationSettings?.tidy().catch((error: unknown) => {
      rendererLogger('chat-notification').warn({ error: error instanceof Error ? error.name : 'unknown' }, 'notification categories could not be tidied')
    })
  }, [foreground, resolvedLocale])

  useEffect(() => {
    if (!platform.androidNotificationSettings || !active) return
    if (!settings.chatMessages) {
      previous.current = null
      dismissNotice(NOTICE_KEY)
      return
    }
    if (!foreground) return
    let current = true
    const silent = !settings.chatSound
    void androidNotificationProblem.fetch(silent).then(({ problem }) => {
      if (!current || problem === undefined) return
      if (!problem) {
        previous.current = null
        dismissNotice(NOTICE_KEY)
        return
      }
      const key = problem === 'app-disabled' ? problem : `${problem}:${silent}`
      if (previous.current === key) return
      previous.current = key
      notify({
        key: NOTICE_KEY,
        tier: 'warning',
        title: t('settings.general.notifications'),
        description: t(ANDROID_NOTIFICATION_PROBLEM_COPY[problem]),
        action: {
          label: t('settings.general.notificationsAndroidOpen'),
          onClick: () => { void openAndroidNotificationSettings(silent, problem) },
        },
      })
    })
    return () => { current = false }
  }, [active, foreground, settings.chatMessages, settings.chatSound, t])
}
