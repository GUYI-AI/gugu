import { nativeDesktopAccountClosureV2 } from './desktopAccountClosureV2'
import type { Keeping } from '../../shared/keeping'
import { nativeDesktopAccountClosure } from './desktopAccountClosure'
import type { Device } from '@gugu/core/shared/types/chat'
import { normalizeDeviceRow } from '@gugu/core/cloud/devices'
import type { HumanAuthSession } from '@gugu/core'
import type { AppPlatform, SystemPermission } from './types'
import type { FeedbackAttachments } from '../../shared/feedback-attachments'
import { readSessionFeedback } from '../lib/diagnostics/sessionFeedback'
import { writeBrowserClipboardText } from './browserClipboard'
import { desktopIpc } from './desktopIpc'
import { unavailableCapability } from './errors'
import { systemSettingsUrl, type HostOs } from '../../shared/system-settings-urls'
import { detectHostOs } from '@shared/host-os'
import { electronAuthCallbacks, subscribeElectronOpenedLinks, watchElectronOpenedLinks } from './electronOpenedLinks'

/** @@@host-os 系统探针只有 `@shared/host-os` 一条;这里只是把 'other' 翻成本地的 ''。 */
function hostOs(): HostOs {
  const kind = detectHostOs()
  return kind === 'other' ? '' : kind
}

/**
 * 桌面上「权限」页列哪几行:**这个系统有那一页可跳**才列(product spec)。
 * 状态读不到不是不列的理由 —— 读不到就写「查不到」;连设置页都没有才不列。
 */
export function desktopSystemPermissions(os: HostOs): SystemPermission[] {
  const rows: SystemPermission[] = []
  if (systemSettingsUrl('notifications', os)) rows.push('notifications')
  if (systemSettingsUrl('fileAccess', os)) rows.push('fileAccess')
  return rows
}

const DESKTOP_SYSTEM_PERMISSIONS: readonly SystemPermission[] = desktopSystemPermissions(hostOs())

function electronApi() {
  return globalThis.window?.electronAPI
}

function unavailable(feature: string): Error {
  return unavailableCapability(feature, 'electron')
}

/**
 * @@@2374 — 命令桥按域名通用。
 *
 * 原来这里是一张一域一分支的 switch,只写了 `auth`;`extensions` 落到 switch 外面返回
 * undefined,再被调用点的 `?.()` 吞掉 —— 于是会话页从来没告诉过主进程「extensions 域
 * 准备好了」,主进程每个扩展宿主动作都等到超时。加一个域就得记得加一个分支,而忘了
 * 不会有任何声音,这种形状迟早还会再咬一次。
 */

/**
 * The desktop's one way to save a file: main's save dialog and write, the same as the Files App's `files.download`
 * (app-files.ts `saveBytesAs`). An `<a download>` here was handed to Electron's own download, which showed no dialog and
 * wrote nothing, so every Save did nothing at all (gugu-dev#1623). Cancelled = `saved: false`; a failure throws, for the
 * caller's own error line.
 */
async function saveThroughMainDialog(blob: Blob, filename: string, leave: Keeping): Promise<{ saved: boolean }> {
  const { rpc } = await import('@renderer/lib/ipc')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  leave.handingOver?.()
  const result = await rpc.extensions.saveFile({ name: filename, bytes })
  if (!result.success) throw new Error(result.error)
  return { saved: result.target !== null }
}

export const electronPlatform: AppPlatform = {
  accountClosure: nativeDesktopAccountClosure,
  accountClosureV2: nativeDesktopAccountClosureV2,
  kind: 'electron',
  documentTitleSuffix: ' Desktop',
  authCallbacks: electronAuthCallbacks,
  watchOpenedLinks: watchElectronOpenedLinks,
  subscribeOpenedLinks: subscribeElectronOpenedLinks,
  oauthBrowser: {
    async openLinkBrowser(url, redirectTo) {
      const api = electronApi()
      if (!api) throw unavailable('OAuth browser')
      await api.invoke('auth:open-link-browser', { url, redirectTo })
    },
    async openBrowser(url) {
      const api = electronApi()
      if (!api) throw unavailable('OAuth browser')
      await api.invoke('auth:open-browser', url)
    },
  },
  /**
   * 桌面**跳得到系统设置、但查不到状态**:macOS 不给应用读通知授权,按文件夹的访问授权
   * 也只能弹框要、不能查(Electron 无接口;node-mac-permissions 2.5.0 实测
   * getAuthStatus('notifications') 直接抛,它有的 full-disk-access 又不是咕咕需要的那一档)。
   * 所以这两行照列,状态如实是 unreadable ——「查不到,去系统设置看」,点一下直达。
   * ❌ 因为查不到就把整页藏掉:那是给「连设置都跳不到」的宿主(浏览器)准备的规矩。
   */
  systemPermissions: DESKTOP_SYSTEM_PERMISSIONS,
  capabilities: {
    directoryPicker: true,
    appVersion: true,
    appUpdates: true,
    agentRuntime: true,
    badge: true,
    clipboard: true,
    notifications: true,
    rendererCommandBridge: true,
    localHumanAuthSession: true,
    backgroundWatch: false,
    barcodeScan: false,
    sessionHost: true,
    modelSettings: true,
    externalFileOpen: true,
    appRelaunch: true,
    shareToApps: false,
    mobileApps: false,
    phoneDevice: false,
    phoneAgentHost: false,
    readingZoomMemory: true,
  },
  async relaunchApp() {
    const api = electronApi()
    if (!api?.relaunchApp) throw unavailable('appRelaunch')
    await api.relaunchApp()
  },
  subscribeAppForeground(listener) {
    const api = electronApi()
    if (!api?.onAppForeground) throw unavailable('App foreground subscription')
    return api.onAppForeground(listener)
  },
  subscribeHostCloudAnswers(listener) {
    const api = electronApi()
    if (!api?.subscribeHostCloudAnswers) throw unavailable('Host cloud answers subscription')
    return api.subscribeHostCloudAnswers(listener)
  },
  subscribeHostAuthRenewal(listener) {
    const api = electronApi()
    if (!api?.onHumanAuthRenewal) throw unavailable('Host auth renewal subscription')
    return api.onHumanAuthRenewal(listener)
  },
  subscribeAppActive(listener) {
    const api = electronApi()
    if (!api?.subscribeAppActive) throw unavailable('App active subscription')
    return api.subscribeAppActive(listener)
  },
  subscribeAppPresence(listener) {
    const api = electronApi()
    if (!api?.subscribeAppPresence) throw unavailable('App presence subscription')
    return api.subscribeAppPresence(listener)
  },
  subscribeLocalDeviceIdentified(listener) {
    const api = electronApi()
    if (!api?.subscribeLocalDeviceIdentified) throw unavailable('Local device identity subscription')
    return api.subscribeLocalDeviceIdentified(listener)
  },
  async selectDirectory() {
    const api = electronApi()
    if (!api?.selectDirectory) throw unavailable('Directory picker')
    return api.selectDirectory()
  },
  async checkForUpdates() {
    const api = electronApi()
    if (!api?.checkForUpdates) throw unavailable('Updates')
    return api.checkForUpdates()
  },
  updateState: async () => electronApi()?.updateState?.() ?? null, // @@@5837 见 main.ts updaterState
  async downloadUpdate() {
    const api = electronApi()
    if (!api?.downloadUpdate) throw unavailable('Updates')
    return api.downloadUpdate()
  },
  async installUpdate() {
    const api = electronApi()
    if (!api?.installUpdate) throw unavailable('Updates')
    return api.installUpdate()
  },
  async fetchChangelog() {
    const api = electronApi()
    if (!api?.fetchChangelog) throw unavailable('Release notes')
    return api.fetchChangelog()
  },
  async collectFeedback(context) {
    const api = electronApi()
    if (!api?.collectFeedback) throw unavailable('Feedback attachments')
    return (await api.collectFeedback(context, await readSessionFeedback(context))) as FeedbackAttachments
  },
  async readDeviceFreeCreditsStatus(expectedUserId) {
    const api = electronApi()
    if (!api?.invoke) throw unavailable('Device free credits status')
    const status = await api.invoke('device:free-credits-status', expectedUserId)
    if (status === null || status === 'granted' || status === 'already_claimed' || status === 'device_full' || status === 'not_confirmed') return status
    throw new Error('Unexpected device free credits status')
  },
  async readDeviceClaimHash() {
    const api = electronApi()
    if (!api?.invoke) throw unavailable('Device claim hash')
    const hash = await api.invoke('device:claim-hash')
    if (typeof hash !== 'string') throw new Error('Unexpected device claim hash')
    return hash
  },
  async getAppVersion() {
    const api = electronApi()
    return api?.getAppVersion ? api.getAppVersion() : ''
  },
  saveFile: saveThroughMainDialog,
  // A picture in a message is fetched by main, without the page's cookies or Referer (electron/web-image-host.ts).
  async fetchWebImage(url) {
    const api = electronApi()
    if (!api?.invoke) throw unavailable('Web pictures')
    const { bytes, contentType } = await api.invoke('web-image:fetch', url) as { bytes: Uint8Array; contentType: string }
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType })
  },
  // Main opens a chat file from this machine's copy (`openAttachmentInSystemApp` → `files:read` op `open-with`): the window
  // never hands its bytes back.
  async openRemoteFile() { throw unavailable('External file open from the window') },
  async writeClipboardText(value) {
    const api = electronApi()
    if (api?.writeClipboardText) {
      await api.writeClipboardText(value)
      return
    }
    await writeBrowserClipboardText(value)
  },
  async writeClipboardImage(png) {
    const api = electronApi()
    if (!api?.writeClipboardImage) throw unavailable('Image clipboard')
    await api.writeClipboardImage(new Uint8Array(await png.arrayBuffer()))
  },
  setBadge(count) {
    electronApi()?.setBadge(count)
  },
  async scanQrCode() {
    throw unavailable('QR scan')
  },
  async showNotification(payload) {
    const api = electronApi()
    if (!api?.showNotification) throw unavailable('Notifications')
    return api.showNotification(payload)
  },
  // 桌面读不到 macOS / Windows 的通知授权真值(见 lib/notificationDiagnostics.ts),权限页不在桌面出现。
  async checkSystemPermission() {
    // 桌面查不到就是查不到 —— 如实回 unreadable,❌ 不猜一个 granted 让界面说谎。
    return 'unreadable'
  },
  async requestSystemPermission() {
    // 系统不给应用弹这两项的授权框,唯一的下一步是去系统设置(systemPermissionAction 也只会走那条)。
    throw unavailable('System permission prompt')
  },
  async openSystemPermissionSettings(permission) {
    // 「去系统里开这项权限」桌面也做得到,走的是全仓唯一那份地址表。
    // 走设备能力页「打开系统设置」那条 IPC(主进程只放行系统设置的 scheme);主窗的 window.open 只放行网页、邮件、电话。
    if (permission !== 'notifications' && permission !== 'fileAccess' && permission !== 'microphone') return false
    const url = systemSettingsUrl(permission, hostOs())
    if (!url) return false
    return await desktopIpc()?.rpc['device-actions:open-system-settings'](url) === true
  },
  async setBackgroundWatch() {
    // 桌面上没有这个概念:窗口最小化了进程照样在跑,连接不会被系统掐。
    throw unavailable('Background watch')
  },
  async shareToApps() {
    throw unavailable('Share to other apps')
  },
  // Present only when main decides sign-outs (accounts in their own processes): the coordinator picks its way by it.
  commitAccountSignOut: globalThis.window?.electronAPI?.commitAccountSignOut,
  listPageSignIns: globalThis.window?.electronAPI?.listPageSignIns,
  describePageSignIn: globalThis.window?.electronAPI?.describePageSignIn,
  openPageSignIn: globalThis.window?.electronAPI?.openPageSignIn,
  forgetPageSignIn: globalThis.window?.electronAPI?.forgetPageSignIn,
  lostPageSignIn: globalThis.window?.electronAPI?.lostPageSignIn,
  moveToPageSignIn: globalThis.window?.electronAPI?.moveToPageSignIn,
  arrivingPageSignIn: globalThis.window?.electronAPI?.arrivingPageSignIn,
  renewPageSignIn: globalThis.window?.electronAPI?.renewPageSignIn,
  leavePageSignIn: globalThis.window?.electronAPI?.leavePageSignIn && ((_shown, next, reviewed) => electronApi()!.leavePageSignIn!(next, reviewed)),
  async writeHumanAuthSession(session: HumanAuthSession) {
    const api = electronApi()
    if (!api?.writeHumanAuthSession) throw unavailable('Local human auth session')
    await api.writeHumanAuthSession(session)
  },
  async clearHumanAuthSession(reason: 'signed-out' | 'lost') {
    const api = electronApi()
    if (!api?.clearHumanAuthSession) throw unavailable('Local human auth session')
    await api.clearHumanAuthSession(reason)
  },
  getPathForFile(file) {
    return electronApi()?.getPathForFile(file) ?? ''
  },
  sendRendererCommandReady(domain) {
    const api = electronApi()
    // ❌ 不用 `?.()`:桥缺了要响亮地说,而不是让主进程那边干等到超时。
    if (!api?.rendererCmdReady) throw unavailable('Renderer command bridge')
    api.rendererCmdReady(domain)
  },
  sendRendererCommandResult(domain, reqId, result) {
    const api = electronApi()
    if (!api?.rendererCmdResult) throw unavailable('Renderer command bridge')
    api.rendererCmdResult(domain, reqId, result)
  },
  async getLocalUsageSnapshot(request) {
    const ipc = desktopIpc()
    if (!ipc) throw unavailable('Local usage snapshot')
    return await ipc.rpc.usage.localDaily(request)
  },
  async getLocalDeviceSelfSnapshot(): Promise<Device | null> {
    const api = electronApi()
    if (!api?.getLocalDeviceSelfSnapshot) return null
    const raw = await api.getLocalDeviceSelfSnapshot()
    if (!raw) return null
    return normalizeDeviceRow(raw)
  },
  async getAgentCreationTools(): Promise<unknown> {
    const api = electronApi()
    if (!api?.getAgentCreationTools) throw unavailable('Agent creation tools')
    return api.getAgentCreationTools()
  },
}
