import { androidPushConfirmed, suppressAndroidLocalPushNotification } from '../mobile/android-push/androidPushState'
import { readPhoneFreeCreditsStatus } from '../mobile/phone-free-credits/phoneFreeCreditsStatus'
import { nativeAndroidAccountClosure } from './androidAccountClosure'
import { nativeAndroidAccountClosureV2 } from './androidAccountClosureV2'
import { nativePhoneAgentHostAvailable } from './phoneAgentHostCapability'
import { localNotificationTap, schedulePhoneNotification } from './phoneNotificationOutlet'
import { conversationNotificationsAvailable, listConversationNotifications, readConversationNotifications, showConversationNotification, subscribeConversationNotificationTaps } from './capacitorChatNotifications'
import { registerPlugin, type PermissionState } from '@capacitor/core'
import { nativeTextSelection } from './nativeTextSelection'
import { BackgroundMode } from '@anuradev/capacitor-background-mode'
import { App } from '@capacitor/app'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
import { Clipboard } from '@capacitor/clipboard'
import { LocalNotifications } from '@capacitor/local-notifications'
import { AndroidSettings, IOSSettings, NativeSettings } from 'capacitor-native-settings'
import { hostCatalog } from '../../shared/host-localization'
import type { SupportedLocale } from '../../shared/locale'
import { getLocaleSnapshot } from '@/i18n/runtime'
import type { AppPlatform, SystemPermission, SystemPermissionState } from './types'
import { createUnsupportedPlatform } from './unsupported'
import { checkForUpdates, downloadUpdate, installUpdate, updateState } from './capacitorAppUpdate'
import { copyImage, openInApps, saveStreamToDevice, saveToDevice, shareToApps, subscribeIncomingShares } from './capacitorShare'
import { PlatformError } from './errors'
import { nativeMediaPermissions } from './capacitorMediaPermissions'
import { nativeOpenedLinksReady, subscribeNativeOpenedLinks, watchNativeOpenedLinks } from './capacitorOpenedLinks'
import { openBrowser, subscribeBrowserFinished } from './capacitorOAuthBrowser'
import { googleIdentityLinkUrl } from '../../shared/google-authorization-url'
import { getSupabaseUrl } from '@gugu/core/cloud/config'

import { phonePageSignInPlatform } from './mobileRuntimeRegistry'

const base = createUnsupportedPlatform('capacitor', 'Capacitor')
declare const __GUGU_TIER__: string
// The phone's native labels (scan overlay, background watch, notification channels) speak the app's language.
const resolvedLocale = (): SupportedLocale => getLocaleSnapshot().resolvedLocale

// @@@scan (#537-A) - native QR scan via ML Kit's startScan, which uses the *bundled* barcode model
function buildCancelOverlay(onCancel: () => void): HTMLElement {
  const labels = hostCatalog(resolvedLocale()).barcodeScan
  const overlay = document.createElement('div')
  overlay.className = 'gugu-scan-overlay'
  const frame = document.createElement('div')
  frame.className = 'gugu-scan-frame'
  const hint = document.createElement('div')
  hint.className = 'gugu-scan-hint'
  hint.textContent = labels.hint
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'gugu-scan-cancel'
  cancel.textContent = labels.cancel
  cancel.addEventListener('click', onCancel)
  overlay.append(frame, hint, cancel)
  return overlay
}

/**
 * product spec:插件给的四档 → 「点这一行该做什么」的三档。
 * Capacitor 只在系统不会再弹框时才给 `denied`(@capacitor/android Bridge.java:
 * shouldShowRequestPermissionRationale 为假才记 DENIED),所以 denied = blocked;
 * `prompt-with-rationale` 是「拒过一次、系统还肯再弹」,仍归 prompt。
 * 安卓 12 及以下的通知没有运行时授权框,插件按「系统里开没开」直接回 granted / denied,同样落进这三档。
 */
export function toSystemPermissionState(state: PermissionState | 'limited'): SystemPermissionState {
  if (state === 'granted' || state === 'limited') return 'granted'
  if (state === 'denied') return 'blocked'
  return 'prompt'
}

/**
 * 电池优化那一行的真值:插件报的是「系统还在优化咕咕吗」,而对咕咕来说**被优化 = 会被掐**,
 * 所以两边正好反过来 —— 没在优化名单里才算 granted。
 * 它永远不会是 blocked:系统那个确认框可以反复弹,这次拒了下次还点得动。
 */
async function checkBatteryOptimization(): Promise<SystemPermissionState> {
  return (await BackgroundMode.checkBatteryOptimizations()).enabled ? 'prompt' : 'granted'
}

async function checkSystemPermission(permission: SystemPermission): Promise<SystemPermissionState> {
  if (permission === 'notifications') {
    return toSystemPermissionState((await LocalNotifications.checkPermissions()).display)
  }
  if (permission === 'batteryOptimization') return checkBatteryOptimization()
  return toSystemPermissionState((await nativeMediaPermissions.checkPermissions())[permission === 'microphone' ? 'microphone' : 'camera'])
}

/** 每项权限直达的系统设置页:通知有「咕咕的通知」专页;相机只能到「咕咕的应用详情」,再点「权限」。 */
const SYSTEM_SETTINGS_PAGE: Partial<Record<SystemPermission, AndroidSettings>> = {
  notifications: AndroidSettings.AppNotification,
  camera: AndroidSettings.ApplicationDetails,
  microphone: AndroidSettings.ApplicationDetails,
  batteryOptimization: AndroidSettings.BatteryOptimization,
}

/**
 * 「后台守着」—— 安卓的前台服务(product spec)。
 *
 * 实测(安卓 16 模拟器,咕咕连 devdb):App 一按 HOME,5 秒之后页面里每 5 秒一次的请求
 * 全部在 5～24 毫秒内失败 —— 不是超时,是被系统当场拒掉;再过约 55 秒连页面里的定时器都不跳了,
 * 静默 5 分半直到切回前台。⇒ 后台期间咕咕根本出不了网,不是「它没去重连」。
 * 前台服务是系统给的唯一交换条件:挂一条用户看得见的常驻通知,换一条不被掐的连接;
 * 顺带 disableWebViewOptimization 让页面在后台仍被当成「可见」,定时器才不会被 Chromium 节流掉。
 *
 * 这里只认一句话(常驻通知上显示的那句)与 null(关掉),状态由调用方持有 ——
 * ❌ 这一层不去猜什么时候该开,那是「谁在看管哪几台机器」才知道的事。
 */
/**
 * ⚠️ 这里是**想要的状态**与**已经生效的状态**两格,中间隔一条串行队列。看着比「直接调插件」绕,
 * 但那个直觉写法实测会把服务关掉:
 *
 * React 的 effect 重挂是「先跑清理、再跑 setup」,两步在同一拍里同步发生,于是同一毫秒内先后
 * 发出 `setBackgroundWatch(null)` 与 `setBackgroundWatch(label)`。两条都是异步派发给原生层,
 * **谁后落地不保证**。2026-09-16 实测(logcat 00:45:07.979 disable / .984 enable):disable 后落地,
 * 前台服务被关掉且没有任何地方显形 —— 一分钟后安卓就把整个进程冻了
 * (`freezing … app.gugu.chat`),那一轮提醒彻底没到。
 *
 * 队列一上,这对「关了又开」在**发出之前**就自相抵消:两次调用先把 desired 写成最终值,
 * 队列跑起来时发现 desired 与 applied 相同 ⇒ 一个原生调用都不发。
 */
type BackgroundWatchNotice = { label: string; text: string | undefined }
let appliedBackgroundWatch: BackgroundWatchNotice | null = null
let desiredBackgroundWatch: BackgroundWatchNotice | null = null
let backgroundWatchQueue: Promise<unknown> = Promise.resolve()

const sameNotice = (a: BackgroundWatchNotice | null, b: BackgroundWatchNotice | null) =>
  a === b || (a !== null && b !== null && a.label === b.label && a.text === b.text)

function backgroundWatchSettings({ label, text }: BackgroundWatchNotice) {
  return {
    title: label,
    // 正文必须自己给:不给的话插件会填它自带的默认句 "App will start faster" ——
    // 一句英文、还讲的是它作者关心的事(2026-09-16 在模拟器通知栏里实际看到)。
    // 这一行回答「它凭什么常驻在我通知栏里」,所以说的是给用户的好处,不是机制。
    // 调用方没给就是看管机器那一句(这条通知原本的用途);#7199 只有「手机当设备」在用时,调用方给它自己的一句。
    text: text ?? hostCatalog(resolvedLocale()).backgroundWatch.text,
    // 小图标也自己给:不给就是插件的默认图形,跟咕咕别的通知不是一家。
    icon: 'ic_stat_gugu',
    // 着色同理 —— 插件默认是它自己的绿(157f1f),与咕咕的 colorAccent 差一截,
    // 两条咕咕通知并排时一眼看得出不是一家。这里写 App 清单里那个值(res/values/colors.xml)。
    color: '07C160',
    // 常驻通知不写时间:它不是「刚刚发生的一件事」,挂上时间戳只会让人以为刚响过。
    showWhen: false,
    // 不响不震:这条通知是「我还守着」的凭证,不是提醒本身 —— 提醒只走那一个通道(系统横幅)。
    silent: true,
    // 点它回到咕咕。
    resume: true,
    // 系统通知类别页上的名字与说明:不给就是插件自带的包名和一句英文。
    channelName: hostCatalog(resolvedLocale()).notificationChannels.backgroundWatch,
    channelDescription: hostCatalog(resolvedLocale()).backgroundWatch.text,
    // 后台时告诉 WebView「你还看得见」,否则 Chromium 会把页面里的定时器冻掉。
    disableWebViewOptimization: true,
  }
}

async function applyBackgroundWatch(): Promise<void> {
  const notice = desiredBackgroundWatch
  if (sameNotice(notice, appliedBackgroundWatch)) return
  if (notice === null) {
    await BackgroundMode.disable()
    appliedBackgroundWatch = null
    return
  }
  // 已经开着就只改字,❌ 不要 disable 再 enable —— 那会让常驻通知闪一下,还会断开一次连接。
  if (appliedBackgroundWatch === null) await BackgroundMode.enable(backgroundWatchSettings(notice))
  else await BackgroundMode.updateNotification(backgroundWatchSettings(notice))
  appliedBackgroundWatch = notice
}

function setBackgroundWatch(label: string | null, text?: string): Promise<void> {
  desiredBackgroundWatch = label === null ? null : { label, text }
  const next = backgroundWatchQueue.then(applyBackgroundWatch, applyBackgroundWatch)
  // 队列自己吞掉失败,免得一次失败把后面所有的开关都连坐;调用方拿到的那条仍然会抛。
  backgroundWatchQueue = next.catch(() => undefined)
  return next
}

const ALERT_CHANNEL_ID = 'gugu-alerts'
const notificationChannels = registerPlugin<{
  ensureQuietChannel(options: { name: string }): Promise<{ id: string }>
  readStatus(options: { alertChannelId: string; silent: boolean }): Promise<{ enabled: boolean; importance?: number; vibrates?: boolean; sounds?: boolean }>
  openSettings(options: { alertChannelId: string; silent: boolean; appWide: boolean }): Promise<void>
  tidy(options: { channels: Array<{ id: string; name: string; description?: string }>; retired: string[] }): Promise<void>
}>('GuguNotificationChannels')
let channelsReady: Promise<string> | null = null

function ensureNotificationChannels(): Promise<string> {
  if (!channelsReady) {
    const labels = hostCatalog(resolvedLocale()).notificationChannels
    channelsReady = Promise.all([
      LocalNotifications.createChannel({ id: ALERT_CHANNEL_ID, name: labels.alerts, importance: 4, vibration: true }),
      notificationChannels.ensureQuietChannel({ name: labels.quiet }),
    ]).then(([, quiet]) => quiet.id, (error: unknown) => {
      channelsReady = null
      throw error
    })
  }
  return channelsReady
}

/**
 * Android keeps a category as it was made until it is made again, and keeps one nothing posts to any more. Renaming by
 * ID leaves what the person chose for it (banner, sound) untouched; a category that does not exist yet is not made here.
 * `default` is made by the local-notifications plugin on every start and nothing of ours posts to it.
 */
function tidyNotificationChannels(): Promise<void> {
  const { notificationChannels: names, backgroundWatch } = hostCatalog(resolvedLocale())
  return notificationChannels.tidy({
    channels: [
      { id: ALERT_CHANNEL_ID, name: names.alerts },
      { id: 'gugu-alerts-quiet-v2', name: names.quiet },
      { id: 'anuradev-capacitor-background-mode-id-v3-silent', name: names.backgroundWatch, description: backgroundWatch.text },
      { id: 'phone-agent-host', name: names.phoneAgent },
    ],
    retired: ['default', 'gugu-alerts-quiet', 'anuradev-capacitor-background-mode-id-v3'],
  })
}


export const capacitorPlatform: AppPlatform = {
  ...base,
  ...phonePageSignInPlatform,
  accountClosure: nativeAndroidAccountClosure,
  accountClosureV2: nativeAndroidAccountClosureV2,
  textSelection: nativeTextSelection,
  accountOAuthBrowser: {
    openBrowser,
    openLinkBrowser: async (url) => openBrowser(googleIdentityLinkUrl(url, getSupabaseUrl())),
    subscribeBrowserFinished,
  },
  authCallbacks: {
    redirectTo: async () => `${guguLinkScheme({ tier: typeof __GUGU_TIER__ === 'undefined' ? undefined : __GUGU_TIER__, devLaunch: false })}://auth/callback`,
    ready: nativeOpenedLinksReady,
    subscribe: (listener, onError) => subscribeNativeOpenedLinks('auth', listener, onError),
  },
  watchOpenedLinks: watchNativeOpenedLinks,
  readDeviceFreeCreditsStatus: readPhoneFreeCreditsStatus,
  capabilities: { ...base.capabilities, clipboard: true, barcodeScan: true, notifications: true, backgroundWatch: true, appUpdates: true, shareToApps: true, externalFileOpen: true, mobileApps: true, phoneDevice: true, get conversationNotifications() { return conversationNotificationsAvailable() }, get phoneAgentHost() { return nativePhoneAgentHostAvailable('android') } },
  async writeClipboardText(value) {
    await Clipboard.write({ string: value })
  },
  writeClipboardImage: copyImage,
  // @@@android-app-update 应用内更新:与桌面同一套接口、同一个状态形状,界面不分宿主(见 capacitorAppUpdate.ts)。
  checkForUpdates,
  updateState,
  downloadUpdate,
  installUpdate,
  systemPermissions: ['notifications', 'camera', 'batteryOptimization', 'microphone'],
  subscribeAppForeground(listener, onError) {
    let active = true
    let handle: { remove: () => Promise<void> } | null = null
    void App.addListener('resume', () => { if (active) listener() }).then((registered) => {
      handle = registered
      if (!active) void registered.remove().catch(onError)
    }, onError)
    return () => {
      if (!active) return
      active = false
      if (handle) void handle.remove().catch(onError)
    }
  },
  subscribeOpenedLinks(listener, onError) {
    return subscribeNativeOpenedLinks('navigation', listener, onError)
  },
  subscribeNotificationClicks(listener) {
    let active = true
    let handle: { remove: () => Promise<void> } | null = null
    // The plugin retains a cold-start tap until this first subscription, after MainLayout is ready.
    void LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
      if (!active || event.actionId !== 'tap') return
      listener(localNotificationTap(event.notification.extra))
    }).then(
      (registered) => {
        handle = registered
        if (!active) void registered.remove().catch(() => undefined)
      },
      () => undefined,
    )
    const stopConversationTaps = subscribeConversationNotificationTaps(listener)
    return () => {
      stopConversationTaps()
      if (!active) return
      active = false
      if (handle) void handle.remove().catch(() => undefined)
    }
  },
  subscribeAppActive(listener) {
    let active = true
    let handle: { remove: () => Promise<void> } | null = null
    // 先报一次当下,调用方不必自己猜初值。
    void App.getState().then((state) => { if (active) listener(state.isActive) }, () => undefined)
    void App.addListener('appStateChange', (state) => { if (active) listener(state.isActive) }).then(
      (registered) => {
        handle = registered
        if (!active) void registered.remove().catch(() => undefined)
      },
      () => undefined,
    )
    return () => {
      if (!active) return
      active = false
      if (handle) void handle.remove().catch(() => undefined)
    }
  },
  async showNotification(payload) {
    if (androidPushConfirmed() && suppressAndroidLocalPushNotification(true, (await App.getState()).isActive, payload.chatId, payload.kind)) {
      return { success: false, displayed: false, error: 'APP_NOT_ACTIVE' }
    }
    // 没权限就回「没弹」,形状同桌面 notifications:show 被系统拒时(electron/main.ts showAppNotification),
    // sendTestNotification 据此给出下一步。❌ 在这里顺手弹授权框 —— 什么时候问由 behavior 定,不由发通知的时机定。
    if (await checkSystemPermission('notifications') !== 'granted') {
      return { success: false, displayed: false, error: 'NOTIFICATIONS_NOT_GRANTED' }
    }
    const quietChannelId = await ensureNotificationChannels()
    // #3416 A chat message that says who spoke is drawn by the native conversation presenter.
    if (payload.presentation && conversationNotificationsAvailable()) {
      return showConversationNotification(payload, payload.presentation, payload.silent ? quietChannelId : ALERT_CHANNEL_ID, hostCatalog(resolvedLocale()).chatCard)
    }
    return schedulePhoneNotification(payload, {
      channelId: payload.silent ? quietChannelId : ALERT_CHANNEL_ID,
      foreground: true,
      // Never request exact-alarm permission for an immediate notification.
      isExactNotification: false,
    })
  },
  async readChatNotifications(accountId, chatIds, nothingUnread) {
    if (conversationNotificationsAvailable()) await readConversationNotifications(accountId, chatIds, nothingUnread)
  },
  async listChatNotifications(accountId, conversations) {
    if (!conversationNotificationsAvailable()) return
    await ensureNotificationChannels()
    // Silent whatever the channel: these messages alerted once already, as the push service's card.
    await listConversationNotifications(accountId, conversations, ALERT_CHANNEL_ID, hostCatalog(resolvedLocale()).chatCard)
  },
  androidNotificationSettings: {
    // The channel is made first: a phone that has not had a message yet still says how one would show.
    read: async (silent) => {
      await ensureNotificationChannels()
      return notificationChannels.readStatus({ alertChannelId: ALERT_CHANNEL_ID, silent })
    },
    open: (silent, appWide) => notificationChannels.openSettings({ alertChannelId: ALERT_CHANNEL_ID, silent, appWide }),
    tidy: tidyNotificationChannels,
  },
  setBackgroundWatch,
  // @@@share-with-apps 系统分享两个方向,见 capacitorShare.ts。
  shareToApps,
  subscribeIncomingShares,
  openRemoteFile: openInApps,
  saveFile: saveToDevice,
  saveStream: saveStreamToDevice,
  checkSystemPermission,
  async requestSystemPermission(permission) {
    if (permission === 'notifications') {
      const { display } = await LocalNotifications.requestPermissions()
      window.dispatchEvent(new Event('gugu:android-notification-permission'))
      return toSystemPermissionState(display)
    }
    if (permission === 'batteryOptimization') {
      // 系统自己的确认框(「允许咕咕一直在后台运行?」),用户点完才 resolve。
      return (await BackgroundMode.requestDisableBatteryOptimizations()).enabled ? 'prompt' : 'granted'
    }
    const media = permission === 'microphone' ? 'microphone' : 'camera'
    return toSystemPermissionState((await nativeMediaPermissions.requestPermissions({ permissions: [media] }))[media])
  },
  async openSystemPermissionSettings(permission) {
    // 安卓上没有这一档(文件与文件夹访问是 macOS 的事):跳不过去,调用方退回文字指路。
    const page = SYSTEM_SETTINGS_PAGE[permission]
    if (!page) return false
    // 插件在用户从设置页回来之后才 resolve —— 调用方 await 完再读一遍真值,正好是改完之后的状态。
    const { status } = await NativeSettings.open({
      optionAndroid: page,
      optionIOS: IOSSettings.App,
    })
    return status
  },
  scanQrCode: async () => {
    // fail-loud (#1122): a denied/blocked camera permission is a real error, not a user
    // cancel — throw so the caller surfaces it, instead of returning null (= cancel).
    const { camera } = await nativeMediaPermissions.requestPermissions({ permissions: ['camera'] })
    if (camera !== 'granted') throw new PlatformError('BARCODE_SCAN_CAMERA_PERMISSION_DENIED')
    // The WebView films and decodes the QR code itself: no native scanner, no barcode models in the app.
    // fail-loud (#1122): a camera that cannot open or a decoder that cannot load is a real error, not a cancel.
    const failed = (err: unknown) => { throw new PlatformError('BARCODE_SCAN_FAILED', { cause: err }) }
    const { default: jsQR } = await import('jsqr').catch(failed)
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).catch(failed)

    return new Promise<string | null>((resolve, reject) => {
      let settled = false
      let frame = 0
      const video = document.createElement('video')
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      const settle = (done: () => void) => {
        if (settled) return
        settled = true
        cancelAnimationFrame(frame)
        for (const track of stream.getTracks()) track.stop()
        document.body.classList.remove('barcode-scanner-active')
        overlay.remove()
        done()
      }
      const finish = (value: string | null) => settle(() => resolve(value))
      const fail = (err: unknown) => settle(() => reject(new PlatformError('BARCODE_SCAN_FAILED', { cause: err })))
      const overlay = buildCancelOverlay(() => finish(null))
      // One frame at a time, scaled to 640 px on the long side: enough for a QR code across the frame.
      const scan = () => {
        if (settled) return
        let code: ReturnType<typeof jsQR> = null
        if (video.videoWidth) {
          const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
          canvas.width = Math.round(video.videoWidth * scale)
          canvas.height = Math.round(video.videoHeight * scale)
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          code = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })
        }
        if (code?.data) finish(code.data)
        else frame = requestAnimationFrame(scan)
      }
      video.className = 'gugu-scan-video'
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      overlay.prepend(video)
      document.body.classList.add('barcode-scanner-active')
      document.body.appendChild(overlay)
      video.play().then(scan, fail)
    })
  },
}
