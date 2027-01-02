import type { Keeping } from '../../shared/keeping'
import type { AccountClosureV2Native } from '../../shared/account-closure-v2'
import type { AccountClosureNative } from '../../shared/account-closure'
import type { LocalUsageRequest, LocalUsageSnapshot } from '@gugu/core/shared/usage/dailyUsage'
import type { RendererCommandDomain } from '../../shared/renderer-command-protocol'
import type { Device } from '@gugu/core/shared/types/chat'
import type { HumanAuthSession } from '@gugu/core'
import type { NativeTextSelection } from './nativeTextSelection'
import type { FileHandle } from '@gugu/core/shared/fileResolver'
import type { FeedbackAttachments, FeedbackContext } from '../../shared/feedback-attachments'

interface PlatformCapabilities {
  directoryPicker: boolean
  appVersion: boolean
  appUpdates: boolean
  agentRuntime: boolean
  badge: boolean
  clipboard: boolean
  notifications: boolean
  /** #3416 The OS shows a chat notification as a conversation (the other person's or the group's face, each message's author). */
  conversationNotifications?: boolean
  rendererCommandBridge: boolean
  localHumanAuthSession: boolean
  barcodeScan: boolean
  sessionHost: boolean
  /** Local model connections and auxiliary settings via the agent-config host. */
  modelSettings?: boolean
  externalFileOpen: boolean
  appRelaunch: boolean
  /**
   * 能让实时连接在 App 切到后台之后继续活着(安卓的前台服务)。
   * 桌面不需要这个概念(窗口关了进程还在),浏览器给不了 —— 所以这是手机壳独有的一位。
   */
  backgroundWatch: boolean
  /**
   * 能把内容交给系统分享面板(product spec)。安卓和 iOS 的壳有(两边的原生 GuguShare 插件):浏览器的 Web Share 要求在点击的那一刻调用,
   * 附件来不及下载;电脑上没有能把内容直接发进微信的系统分享。
   */
  shareToApps: boolean
  /** This shell can install and run phone Apps. */
  mobileApps: boolean
  /** This shell implements the native phone tools and installation identity. */
  phoneDevice: boolean
  /** A registered native phone Agent host; independent of Android phone tools. */
  phoneAgentHost?: boolean
  /**
   * 记住看文件、看图时最后用的阅读缩放,下次打开照它。阅读缩放靠滚轮、缩放键、菜单设定,只有电脑上有;
   * 手机上的捏合、双击只是看一眼,不留下比例,所以手机壳没有这一位(读写都不发生)。
   */
  readingZoomMemory: boolean
  /** This shell registers an owner-verified native calendar settings surface. */
  calendarSettings?: boolean
}

export type SaveResult = { saved: boolean; announced?: boolean }
/** A file to save that is read as it is written: `stream` yields its bytes in order, frames of at most FILE_CHUNK_BYTES. */
export interface SaveStream { size: number; contentType: string; stream(): AsyncIterable<Uint8Array> }

/** 交给系统分享面板的一份内容。附件只给地址,由宿主自己取字节,交出去的是文件本身。 */
export type ShareToAppsPayload = ShareContent & {
  /** Aborted: the person gave up while the bytes were being read, and no sheet is shown. */
  signal?: AbortSignal
} & ({ files?: undefined; blobs?: undefined; leave?: Keeping } | { leave: Keeping })
export interface ShareContent {
  text?: string
  title?: string
  files?: Array<{ file: FileHandle; name: string; mimeType?: string }>
  /** Bytes made here (a live document's text, say), shared as files beside `files`. */
  blobs?: Array<{ blob: Blob; name: string }>
}

/** 没收下的原因,给界面挑一句用户看得懂的话;原文只进日志。 */
export type IncomingShareFailure = 'tooLarge' | 'refused' | 'unreadable'

/** 别的 App 分享进来的一份内容,字节已读成 File;failures = 没能收下的那几个,界面要当面说。 */
export interface IncomingShare {
  text: string | null
  files: File[]
  failures: Array<{ name: string | null; reason: IncomingShareFailure }>
}

/** 手机「权限」页列出的系统权限。只列咕咕真用到、要用户点头的(product spec)。 */
export type SystemPermission = 'notifications' | 'camera' | 'fileAccess' | 'batteryOptimization' | 'microphone'

/**
 * 系统当下给的真值,按「点这一行该做什么」切成四档:
 *   granted    —— 已开启
 *   prompt     —— 未开启,系统还会弹授权框
 *   blocked    —— 未开启,系统不会再弹(安卓上拒过两次即永久拒绝,或在系统设置里关了),只能去系统设置改
 *   unreadable —— 系统**不让应用查**这一项(macOS 的通知授权与按文件夹的访问授权都是这样)。
 *                 如实说「查不到」,点进去直达系统设置 —— ❌ 既不编一个「已开启」,也不因此把整页藏掉。
 */
export type SystemPermissionState = 'granted' | 'prompt' | 'blocked' | 'unreadable'

export type DeviceFreeCreditsStatus = 'granted' | 'already_claimed' | 'device_full' | 'not_confirmed' | null

/**
 * #3416 Who a chat notification is about, for hosts whose OS draws a conversation (`capabilities.conversationNotifications`).
 * Faces are drawn bitmaps as `data:` URLs; `null` = the picture could not be drawn (the host shows its unavailable
 * state, never another identity's face). Names and faces are resolved on this device from the identity directory and
 * are never part of what a push provider is sent.
 */
/** A tap on a system notification: the conversation it opens (on Android's message card holding several, the newest one's) and the message, when the notification knows it. */
export type NotificationTap = { inbox?: boolean; chatId: string | null; messageId?: string }
/** A conversation a cold start found new on Android's message card: no count, only that it is new (@@@cold-start-card). */
export type CardListed = { id: string; kind: 'dm' | 'group'; name: string; body: string; sentAt: number; author: string }

export type ChatNotificationPresentation = (
  | { messageId: string; noticeId?: never }
  | { noticeId: string; messageId?: never }
) & {
  accountId: string
  /** The message's own time, epoch ms. */
  sentAt: number
  conversation: { id: string; kind: 'dm' | 'group'; name: string; avatar: string | null }
  /** The message's real author; `id` is null for a deleted account; `name` is the chat's own unknown-member label when the identity is not known. */
  author: { id: string | null; name: string; avatar: string | null }
  /** Refresh of a notification already showing for this message (faces drawn late): same message, no new alert. */
  update?: true
}

/** What Gugu stays in the background for. The host words its ongoing notification from these. */
export interface BackgroundWatch {
  /** Computers whose sessions are being watched. */
  computers: number
  /** New chat messages are being received. */
  messages: boolean
  /** An agent may use this phone. */
  phone: boolean
  /** The phone action running right now, by its name; null when none. */
  action: string | null
}

export interface AppPlatform {
  accountClosure: AccountClosureNative
  accountClosureV2?: AccountClosureV2Native
  kind: 'electron' | 'capacitor' | 'web'
  /** What follows the brand's name in the window title. */
  documentTitleSuffix: string
  textSelection?: NativeTextSelection
  capabilities: PlatformCapabilities
  /** Login callbacks arrive before the authenticated navigation tree exists. */
  authCallbacks?: {
    redirectTo: () => Promise<string>
    ready: () => Promise<void>
    subscribe: (listener: (url: string) => void, onError: (error: unknown) => void) => () => void
  }
  /** Every link the OS hands this app (system link handler, cold launch), as it arrives, before and after sign-in. */
  watchOpenedLinks?: (listener: (url: string) => void, onError: (error: unknown) => void) => () => void
  oauthBrowser?: {
    openBrowser: (url: string) => Promise<void>
    openLinkBrowser?: (url: string, redirectTo: string) => Promise<void>
    subscribeBrowserFinished?: (listener: () => void, onError: (error: unknown) => void) => Promise<() => void>
  }
  /** Account management may be available before anonymous provider login is enabled. */
  accountOAuthBrowser?: AppPlatform['oauthBrowser']
  /**
   * 这个宿主**读得到系统真值**的权限,顺序 = 「权限」页上的行序(product spec)。
   * 空数组 = 这台机器上一行都读不到,「权限」这一项连同整页都不出现。
   * ❌ 不要在页面或导航里再判断一次平台 —— 谁能列哪几行,只有宿主自己说了算。
   */
  systemPermissions: readonly SystemPermission[]
  subscribeAppForeground: (listener: () => void, onError: (error: unknown) => void) => () => void
  /** The backend answered the host process's own cloud request; `served`: with success. Only hosts that make any implement it (desktop). */
  subscribeHostCloudAnswers?: (listener: (served: boolean) => void) => () => void
  /** The host process holds this access token and found it spent; the session coordinator renews it. Only hosts whose own process sends with the window's token implement it (desktop). */
  subscribeHostAuthRenewal?: (listener: (accessToken: string) => void) => () => void
  /**
   * App 此刻在不在前台 —— 订阅时先用当前值回调一次,之后每次变化再回调。
   *
   * ⚠️ 为什么不能用 `document.visibilityState` 代替:「后台守着」(setBackgroundWatch)开着时,
   * 前台服务会持续告诉 WebView「你还看得见」(否则 Chromium 冻掉页面里的定时器),
   * 于是 App 明明在后台,页面仍然自称 visible。只有宿主自己知道真相。
   * 桌面同理:主窗关了 backgroundThrottling,最小化、被遮住、切到别的应用时页面照样 visible(main.ts @@@app-active)。
   * 宿主答不上来就不实现它,调用方退回 visibilityState —— 那是没有前台服务的宿主,不会被骗。
   */
  subscribeAppActive?: (listener: (active: boolean) => void) => () => void
  /** The person left the app / came back (main.ts @@@app-presence): switching between the app's own windows is no leaving. Desktop only. */
  subscribeAppPresence?: (listener: (present: boolean) => void) => () => void
  /** 本机宿主在当前账号的设备里认出了这台电脑(拿到登录、查到自己那一行)。没有本机设备的宿主不实现。 */
  subscribeLocalDeviceIdentified?: (listener: () => void) => () => void
  selectDirectory: () => Promise<string | null>
  checkForUpdates: () => Promise<unknown>
  updateState?: () => Promise<unknown> // @@@5837 问宿主更新现在什么状态(main.ts updates:state);答不上来就不实现
  downloadUpdate: () => Promise<unknown>
  installUpdate: () => Promise<unknown>
  /**
   * @@@5758 让宿主去取更新说明。渲染层的 origin(gugu-app://app)对下载站是跨源,而下载站不发
   * CORS 头 —— 渲染层自己 fetch 会被浏览器层拦掉。宿主主进程没有同源策略。
   * 宿主答不上来就**不实现它**,调用方退回渲染层 fetch(web/移动端本来就走得通)。
   */
  fetchChangelog?: () => Promise<unknown>
  getAppVersion: () => Promise<string>
  /** 问题反馈打开前在本机收好的附件(截图、会话记录、日志);只有桌面有,别的宿主表单里没有附件这一块。 */
  collectFeedback?: (context: FeedbackContext) => Promise<FeedbackAttachments>
  /** 本机设备的免费额度认领结果；没有桌面缓存的宿主不提供。 */
  readDeviceFreeCreditsStatus?: (expectedUserId?: string) => Promise<DeviceFreeCreditsStatus>
  /** 本机硬件标识的哈希(shared/device-free-credits `deviceClaimHash`),按设备限领的东西用;拿不到硬件标识的宿主(网页)不提供。 */
  readDeviceClaimHash?: () => Promise<string>
  /**
   * 用系统应用打开一个附件。字节怎么拿由宿主挑:桌面要字节(交给主进程落盘再打开),安卓要签名链接(原生自己下),
   * 网页开新标签页。两样都按需取,宿主只调它要的那一样。
   */
  openRemoteFile: (file: FileHandle, filename: string, leave: Keeping) => Promise<void>
  /**
   * 「保存」:把这份字节存成一个文件。桌面走主进程的保存框(和 Files 的下载同一份);网页交给浏览器的下载(a[download]);
   * 手机上图片和视频进相册,其他文件交给系统的「保存到…」。saved:false = 人在系统界面里取消了(不是失败);写不进去照常抛。
   * announced:系统已经自己告诉过人存好了,界面别再报一遍。
   * `signal` 在字节交给系统之前能取消;交出去的那一刻调 `handedOver`(只有手机壳调),之后取消不了了。
   */
  saveFile: (blob: Blob, filename: string, leave: Keeping, signal?: AbortSignal, handedOver?: () => void) => Promise<SaveResult>
  /** 「保存」 of bytes still arriving: the phone shells write them to disk as they come, so a file's size is not held in memory. */
  saveStream?: (source: SaveStream, filename: string, leave: Keeping, signal?: AbortSignal, handedOver?: () => void) => Promise<SaveResult>
  /** A picture a message names by a web address, fetched for the reader without their cookies or Referer (a public host only). */
  fetchWebImage: (url: string) => Promise<Blob>
  writeClipboardText: (value: string) => Promise<void>
  /** A PNG picture onto the system clipboard; the desktop writes it from main, so it works whichever window has focus. */
  writeClipboardImage: (png: Blob) => Promise<void>
  setBadge: (count: number) => void
  // @@@scan (#537-A) - native camera QR/barcode scan; resolves the decoded raw string a user would
  // otherwise paste, or null if cancelled. Only the capacitor adapter implements it (capability gate).
  scanQrCode: () => Promise<string | null>
  openWaitCard?: (accountId: string, signal: AbortSignal) => (lines: string[], alert: boolean, silent: boolean) => Promise<void>
  showNotification: (payload: { plainCardAccount?: string; title: string; body?: string; chatId?: string | null; messageId?: string; silent?: boolean; kind?: 'chat_message' | 'task_attention'; presentation?: ChatNotificationPresentation; replaces?: string }) => Promise<unknown>
  /** iPhone only: how a notification shows while the phone is in use; 'none' = no banner. */
  readBannerStyle?: () => Promise<'banner' | 'alert' | 'none'>
  androidNotificationSettings?: {
    /** `vibrates` / `sounds`: what the channel a chat message goes to does now; absent where it cannot be read. */
    read(silent: boolean): Promise<{ enabled: boolean; importance?: number; vibrates?: boolean; sounds?: boolean }>
    open(silent: boolean, appWide: boolean): Promise<void>
    /** Names the app's notification categories in its current language and removes the ones nothing posts to. */
    tidy(): Promise<void>
  }
  /**
   * 手机「权限」页的三个动作(product spec),由 systemPermissions 能力位把门;
   * 没有这个能力的平台抛错,❌ 静默返回一个假状态。
   * check —— 读系统当下的真值,❌ 返回咕咕自己记下的状态。
   * request —— 系统还肯弹就弹授权框,返回弹完之后的真值。
   * openSettings —— 跳到系统里咕咕对应的设置页;`false` = 这台设备跳不过去,调用方要说清去哪改。
   */
  checkSystemPermission: (permission: SystemPermission) => Promise<SystemPermissionState>
  requestSystemPermission: (permission: SystemPermission) => Promise<SystemPermissionState>
  openSystemPermissionSettings: (permission: SystemPermission) => Promise<boolean>
  /**
   * 「后台守着」的开关:传一份事实 = 开着,常驻通知照它写;传 null = 关掉。
   *
   * 为什么需要它:实测(安卓 16)App 一切到后台,系统 5 秒内就把它的网断了 —— 每一次请求都在
   * 20 毫秒内被当场拒掉,不是超时;再过约一分钟连页面里的定时器都冻住。于是 agent 干完那一刻
   * 的推送根本到不了手机。安卓给的唯一交换条件是前台服务:挂一条用户看得见的常驻通知,
   * 换一条不被掐的连接。
   *
   * 由 backgroundWatch 能力位把门;没有这个能力的宿主抛错,❌ 不静默 no-op
   * (静默 no-op 会让调用方以为守住了,而人收不到提醒时没有任何地方显形)。
   * 谁开谁负责关:它不记忆状态,页面卸载就该关掉。
   */
  setBackgroundWatch: (watch: BackgroundWatch | null) => Promise<void>
  /** 弹出系统分享面板即 resolve;取附件失败、面板打不开都抛,调用方当面说「没能分享」。由 shareToApps 能力位把门。 */
  shareToApps: (payload: ShareToAppsPayload) => Promise<void>
  /** 别的 App 分享进来的内容;订阅前收到的那一份在订阅时补发。只有安卓壳有这个口。 */
  subscribeIncomingShares?: (listener: (share: IncomingShare) => void) => () => void
  /** 系统交给 App 打开的链接(手机和桌面的 gugu://,安卓还有 https 的 App Links),登录回调除外;拉起 App 的那一条在第一次订阅时补发。手机壳和桌面有这个口。 */
  subscribeOpenedLinks?: (listener: (url: string) => void, onError: (error: unknown) => void) => () => void
  /** 用户点了咕咕发的系统通知;拉起 App 的那一次在首次订阅时补发。只有安卓壳有此口,桌面走 notificationClicked。 */
  subscribeNotificationClicks?: (listener: (click: NotificationTap) => void) => () => void
  /** Android's message card: these conversations were read to their end, so they leave its count; with nothing of mine
   * unread, the card goes (the push service's too). */
  readChatNotifications?: (accountId: string, chatIds: string[], nothingUnread: boolean) => Promise<void>
  /** Android's message card at a cold start: the conversations new since the app last ran take over the push service's card. */
  listChatNotifications?: (accountId: string, conversations: CardListed[]) => Promise<void>
  /**
   * 主进程先定下这个账号登出(只在账号各跑自己的进程时有此口):记下登出、账号进程退场;定下之后窗口的登录镜像还没删掉的,
   * 以 cleanupFailed 答回(要接着清),❌ 不当成没登出。定不下就抛错,账号照旧。
   */
  commitAccountSignOut?: (ownerId: string) => Promise<{ cleanupFailed: string | null }>
  /** Accounts kept signed in (accounts in their own processes; the phone): every one on this device, the one shown included. */
  listPageSignIns?: () => Promise<import('../../shared/account-process-mode').ListedPageSignIn[]>
  /** Accounts kept signed in: the page says what the account it shows is (the switcher's row for it). */
  describePageSignIn?: (accountId: string, space: import('../../shared/account-process-mode').PageSpace) => Promise<void>
  /** Accounts kept signed in: the sign-in kept for that account, for a switch to it; null when there is none. */
  openPageSignIn?: (accountId: string) => Promise<{ access_token: string; refresh_token: string } | null>
  /** Accounts kept signed in: a kept account not shown had its sign-in renewed; keep the new one in its place. */
  renewPageSignIn?: (accountId: string, tokens: { access_token: string; refresh_token: string }) => Promise<void>
  /** The phone keeps its sign-ins itself (the desktop's are kept by main as the mirror is written): each sign-in taken. */
  keepPageSignIn?: (session: import('@supabase/supabase-js').Session) => Promise<void>
  /** The phone: that account signed out; it leaves this device. */
  forgetPageSignIn?: (accountId: string) => Promise<void>
  /** Accounts kept signed in: the server ended that account's sign-in. It stays listed as signed out. */
  lostPageSignIn?: (accountId: string, disabled?: boolean) => Promise<void>
  /**
   * Moves the app to the server a kept account is on (`server`; null = the official one) and shows that account there
   * (@@@kept-server): the page reloads or the app restarts. Returns unmoved when the person stays.
   */
  moveToPageSignIn?: (accountId: string, server: string | null, reviewed?: number | null) => Promise<void>
  /** The account the app was just moved to this server to show; answered once. */
  arrivingPageSignIn?: () => string | null
  /** The account shown is about to be left for `next` and stays signed in; false when it is not left (desktop: tasks are running). */
  leavePageSignIn?: (shown: import('@supabase/supabase-js').Session, next: HumanAuthSession, reviewed?: number | null) => Promise<boolean>
  writeHumanAuthSession: (session: HumanAuthSession) => Promise<void>
  /** 登出了,还是会话永久丢了(主进程据此决定 getAuth 是答「没登录」还是抛「会话丢了」)。 */
  clearHumanAuthSession: (reason: 'signed-out' | 'lost') => Promise<void>
  /**
   * 重启整个应用(设置 → 设备动作里的「重启」)。
   * 由 appRelaunch capability 把门;没有这个能力的平台抛错,❌ 不静默 no-op。
   */
  relaunchApp: () => Promise<void>
  getPathForFile?: (file: File) => string
  sendRendererCommandReady: (domain: RendererCommandDomain) => void
  sendRendererCommandResult: (domain: RendererCommandDomain, reqId: string, result: unknown) => void
  // @@@local-device-self - Returns this machine's device row as soon as the desktop
  getLocalDeviceSelfSnapshot?: () => Promise<Device | null>
  /**
   * 用量页(product spec):本机按天×引擎的用量汇总(会话/运行区间/各家 CLI 日志里的 token)。
   * 只有带本地库的桌面宿主有;网页与手机只读云端,没有这个口。
   */
  getLocalUsageSnapshot?: (request: LocalUsageRequest) => Promise<LocalUsageSnapshot>
  /** Electron main-process reachable agent creation tools; unavailable on web/mobile. */
  getAgentCreationTools?: () => Promise<unknown>
}
