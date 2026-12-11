import { unsupportedAccountClosureV2 } from './desktopAccountClosureV2'
import { unsupportedAccountClosure } from '../../shared/account-closure'
import type { AppPlatform } from './types'
import { unavailableCapability } from './errors'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'
import { writeBrowserClipboardImage } from './browserClipboard'

export function createUnsupportedPlatform(
  kind: AppPlatform['kind'],
  label: string,
): AppPlatform {
  const unsupported = (capability: string): Error => unavailableCapability(capability, label)

  return {
    accountClosure: unsupportedAccountClosure,
    accountClosureV2: unsupportedAccountClosureV2,
    kind,
    documentTitle: '咕咕',
    systemPermissions: [],
    capabilities: {
      directoryPicker: false,
      appVersion: false,
      appUpdates: false,
      agentRuntime: false,
      badge: false,
      clipboard: false,
      notifications: false,
      rendererCommandBridge: false,
      localHumanAuthSession: false,
      barcodeScan: false,
      sessionHost: false,
      modelSettings: false,
      externalFileOpen: false,
      appRelaunch: false,
      backgroundWatch: false,
      shareToApps: false,
      mobileApps: false,
      phoneDevice: false,
      phoneAgentHost: false,
      readingZoomMemory: false,
    },
    subscribeAppForeground: () => () => {},
    subscribeHostCloudAnswers: () => () => {},
    selectDirectory: async () => { throw unsupported('Directory picker') },
    checkForUpdates: async () => { throw unsupported('Updates') },
    downloadUpdate: async () => { throw unsupported('Updates') },
    installUpdate: async () => { throw unsupported('Updates') },
    getAppVersion: async () => { throw unsupported('App version') },
    openRemoteFile: async () => { throw unsupported('External file open') },
    saveFile: async () => { throw unsupported('Save file') },
    // Without a host process: the page's own fetch, sending no cookies and no Referer; a site that does not allow it
    // (no CORS) is refused, and the picture says it cannot be shown.
    fetchWebImage: async (href) => {
      const url = publicWebUrl(href)
      if (!url) throw new Error('Pictures are only fetched from public web addresses')
      const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: 'image/*' } })
      if (!response.ok) throw new Error(`The picture's site answered ${response.status}`)
      const blob = await response.blob()
      if (!blob.type.startsWith('image/')) throw new Error(`Not a picture (${blob.type || 'no type'})`)
      return blob
    },
    writeClipboardText: async () => { throw unsupported('Clipboard') },
    writeClipboardImage: writeBrowserClipboardImage,
    setBadge: () => { throw unsupported('Badge updates') },
    scanQrCode: async () => { throw unsupported('QR scan') },
    showNotification: async () => { throw unsupported('Notifications') },
    checkSystemPermission: async () => { throw unsupported('System permissions') },
    requestSystemPermission: async () => { throw unsupported('System permissions') },
    openSystemPermissionSettings: async () => { throw unsupported('System permissions') },
    setBackgroundWatch: async () => { throw unsupported('Background watch') },
    shareToApps: async () => { throw unsupported('Share to other apps') },
    writeHumanAuthSession: async () => { throw unsupported('Local human auth session') },
    clearHumanAuthSession: async () => { throw unsupported('Local human auth session') },
    relaunchApp: async () => { throw unsupported('App relaunch') },
    sendRendererCommandReady: () => { throw unsupported('Renderer command bridge') },
    sendRendererCommandResult: () => { throw unsupported('Renderer command bridge') },
  }
}
