import { nativeIOSAccountClosure } from './iosAccountClosure'
import { saveStreamToDevice, saveToDevice, shareToApps } from './capacitorShare'
import { subscribeNativeOpenedLinks, watchNativeOpenedLinks } from './capacitorOpenedLinks'
import { localNotificationTap, schedulePhoneNotification } from './phoneNotificationOutlet'
import { LocalNotifications } from '@capacitor/local-notifications'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { IOSSettings, NativeSettings } from 'capacitor-native-settings'
import type { IOSOwnerBinding } from '../mobile/ios-runtime/iosOwnerClient'
import { App } from '@capacitor/app'
import { Clipboard } from '@capacitor/clipboard'
import type { AppPlatform } from './types'
import { createUnsupportedPlatform } from './unsupported'
import { rendererLogger } from '../lib/log'
import { nativeTextSelection } from './nativeTextSelection'
import { nativePhoneAgentHostAvailable } from './phoneAgentHostCapability'
import { iosCalendarPermissionsAvailable } from '../mobile/ios-calendar/iosCalendarPermissionsAvailability'
import { iosOwnerSnapshotEntry } from './mobileRuntimeRegistry'
import { readIOSAppVersion } from './iosAppVersion'
import { readPhoneFreeCreditsStatus } from '../mobile/phone-free-credits/phoneFreeCreditsStatus'
import { readPhoneDeviceClaimHash } from '../mobile/phone-free-credits/phoneDeviceId'

const push = registerPlugin<{
  requestAuthorization(input: { expectedBinding: IOSOwnerBinding }): Promise<{ visibleAlertsAllowed: boolean }>
}>('GuguPushNotifications')
import { phonePageSignInPlatform } from './mobileRuntimeRegistry'

const notificationStyle = registerPlugin<{ read(): Promise<{ style: 'banner' | 'alert' | 'none' }> }>('GuguNotificationStyle')
const base = createUnsupportedPlatform('capacitor', 'iOS')
const lifecycleError = (error: unknown) => rendererLogger('ios/lifecycle').error({ error }, 'Cannot observe application lifecycle')

/** Foreground client only. Missing Android plugins never become advertised iOS capabilities. */
export const iosPlatform: AppPlatform = {
  ...base,
  ...phonePageSignInPlatform,
  accountClosure: nativeIOSAccountClosure,
  textSelection: nativeTextSelection,
  capabilities: { ...base.capabilities, appVersion: true, clipboard: true, shareToApps: true, get notifications() { return Capacitor.isPluginAvailable('GuguPushNotifications') },
    get phoneAgentHost() { return nativePhoneAgentHostAvailable('ios') },
    get calendarSettings() { return iosCalendarPermissionsAvailable() },
  },
  get systemPermissions() { return Capacitor.isPluginAvailable('GuguPushNotifications') ? ['notifications'] as const : [] },
  async checkSystemPermission(permission) {
    if (permission !== 'notifications') return 'unreadable'
    const value = (await LocalNotifications.checkPermissions()).display
    return value === 'granted' ? 'granted' : value === 'prompt' || value === 'prompt-with-rationale' ? 'prompt' : 'blocked'
  },
  async requestSystemPermission(permission) {
    if (permission !== 'notifications') return 'unreadable'
    const owner = iosOwnerSnapshotEntry.get()()
    if (owner.status !== 'ready' || !owner.binding) throw new Error('Current native owner is unavailable')
    const result = await push.requestAuthorization({ expectedBinding: owner.binding })
    window.dispatchEvent(new Event('gugu:ios-push-permission'))
    return result.visibleAlertsAllowed ? 'granted' : 'blocked'
  },
  readBannerStyle: async () => (await notificationStyle.read()).style,
  async openSystemPermissionSettings(permission) {
    if (permission !== 'notifications' && permission !== 'microphone') return false
    return (await NativeSettings.openIOS({ option: IOSSettings.App })).status
  },
  async showNotification(payload) {
    if ((await LocalNotifications.checkPermissions()).display !== 'granted') {
      return { success: false, displayed: false, error: 'NOTIFICATIONS_NOT_GRANTED' }
    }
    // Background alerts belong to APNs; a briefly live WebView must not add a duplicate.
    if (!(await App.getState()).isActive) return { success: false, displayed: false, error: 'APP_NOT_ACTIVE' }
    return schedulePhoneNotification(payload, { sound: payload.silent ? undefined : 'default' })
  },
  subscribeNotificationClicks(listener) {
    let active = true
    const handle = LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
      if (active && event.actionId === 'tap') listener(localNotificationTap(event.notification.extra))
    })
    return () => { active = false; void handle.then(value => value.remove()).catch(lifecycleError) }
  },
  saveFile: saveToDevice,
  saveStream: saveStreamToDevice,
  shareToApps,
  getAppVersion: async () => readIOSAppVersion(),
  readDeviceFreeCreditsStatus: readPhoneFreeCreditsStatus,
  readDeviceClaimHash: readPhoneDeviceClaimHash,
  watchOpenedLinks: watchNativeOpenedLinks,
  subscribeOpenedLinks: (listener, onError) => subscribeNativeOpenedLinks('navigation', listener, onError),
  writeClipboardText: async (string) => { await Clipboard.write({ string }) },
  subscribeAppForeground(listener, onError) {
    let active = true
    let remove: (() => Promise<void>) | undefined
    void App.addListener('resume', () => { if (active) listener() }).then((handle) => {
      if (active) remove = () => handle.remove()
      else void handle.remove().catch(onError)
    }, onError)
    return () => {
      active = false
      if (remove) void remove().catch(onError)
    }
  },
  subscribeAppActive(listener) {
    let active = true
    let changed = false
    let remove: (() => Promise<void>) | undefined
    void App.addListener('appStateChange', (state) => {
      changed = true
      if (active) listener(state.isActive)
    }).then((handle) => {
      if (active) remove = () => handle.remove()
      else void handle.remove().catch(lifecycleError)
    }, lifecycleError)
    // Do not let a delayed initial read overwrite a newer lifecycle event.
    void App.getState().then((state) => { if (active && !changed) listener(state.isActive) }, lifecycleError)
    return () => {
      active = false
      if (remove) void remove().catch(lifecycleError)
    }
  },
}
