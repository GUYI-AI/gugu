import { nativeTheme, type BrowserWindow } from 'electron'
import type { DevicePreferences } from '../shared/device-preferences'
import type { createDesktopTrayHost } from './desktop-tray-host'
import { hostCopy, hostLocaleStore } from './host-locale-store'
import { applyNativeThemePreference } from './native-appearance'

type SessionBridge = typeof import('./sessionpage/emdash-main-bridge')

interface DesktopHostPresentationDeps {
  readonly emdashBridge: Pick<SessionBridge, 'setSessionHostCopy' | 'setSessionHostLocale'> | null
  readonly mainWindow: BrowserWindow | null
  trayHost: Pick<ReturnType<typeof createDesktopTrayHost>, 'refreshTrayChrome' | 'setTrayBadgeEnabled'>
  refreshApplicationMenu: () => void
}

export function createDesktopHostPresentation(deps: DesktopHostPresentationDeps) {
  const { trayHost, refreshApplicationMenu } = deps

  /**
   * @@@5301 把当下的语言推给会话页那一侧:agent 通知的文案,和语言本身(App 名字按它挑,host-locale.ts)。
   * 启动时推一次、语言切换时再推一次 —— 会话页自己够不到宿主的语言 store(跨界只会拿到复制品)。
   */
  function publishSessionHostLocale(): void {
    if (!deps.emdashBridge) return
    deps.emdashBridge.setSessionHostCopy(hostCopy().sessionHost)
    deps.emdashBridge.setSessionHostLocale(hostLocaleStore().current())
  }

  function publishWindowChromeLabels(): void {
    deps.mainWindow?.webContents.send(
      'window-chrome:labels-changed',
      hostCopy().windowChrome,
    )
  }

  /** Resolve the host's language again (its preference changed, or the system's languages may have); its surfaces follow a change. */
  function applyHostLocale(preference?: DevicePreferences['locale']): void {
    if (!hostLocaleStore().apply(preference)) return
    trayHost.refreshTrayChrome()
    refreshApplicationMenu()
    publishSessionHostLocale()
    publishWindowChromeLabels()
    tellHostPresentationChanged()
  }

  /**
   * @@@device-preferences — the host applies this device's preferences from its own settings (shared/device-preferences.ts):
   * at startup, before the window's contents load, and on every change. ❌ The renderer pushing them: one owner of each value.
   */
  function applyDevicePreferences(preferences: DevicePreferences): void {
    applyNativeThemePreference(process.platform, nativeTheme, preferences.theme)
    applyHostLocale(preferences.locale)
    trayHost.setTrayBadgeEnabled(preferences.trayBadge)
  }

  function currentHostLocale(): string {
    return hostLocaleStore().current()
  }

  // 语言与色调是宿主自己的记录(HostLocaleStore、windowTone),App 的上下文从这里读;变了告诉会话页那一侧。
  const hostPresentationListeners = new Set<() => void>()
  function tellHostPresentationChanged(): void {
    for (const listener of hostPresentationListeners) listener()
  }

  return {
    publishSessionHostLocale,
    applyHostLocale,
    applyDevicePreferences,
    currentHostLocale,
    hostPresentationListeners,
    tellHostPresentationChanged,
  }
}
