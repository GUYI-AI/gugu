import { nativeTheme, type BrowserWindow } from 'electron'
import type { DevicePreferences } from '../shared/device-preferences'
import type { createDesktopTrayHost } from './desktop-tray-host'
import { onWindowAppearance } from './foundation/window-appearance'
import { hostCopy, hostLocaleInstalled, hostLocaleStore } from './host-locale-store'
import { applyNativeThemePreference } from './native-appearance'
interface DesktopHostPresentationDeps {
  state: Readonly<{
    emdashBridge: Pick<typeof import('./sessionpage/emdash-main-bridge'), 'setSessionHostCopy' | 'setSessionHostLocale'> | null
    mainWindow: BrowserWindow | null
  }>
  trayHost: Pick<ReturnType<typeof createDesktopTrayHost>, 'refreshTrayChrome' | 'setTrayBadgeEnabled'>
  refreshApplicationMenu: () => void
}

export function createDesktopHostPresentation(deps: DesktopHostPresentationDeps) {
  const { trayHost, refreshApplicationMenu } = deps
  const hostPresentationListeners = new Set<() => void>()
  const host = {
    // @@@5301 The session page cannot read the host store across the boundary. Send the current locale and
    // notification copy at boot and on locale changes so the agent sees the right app name and wording.
    publishSessionHostLocale() {
      const bridge = deps.state.emdashBridge
      if (!bridge) return
      bridge.setSessionHostCopy(hostCopy().sessionHost)
      bridge.setSessionHostLocale(hostLocaleStore().current())
    },
    /** True when the language changed (everyone who follows it was told). */
    applyHostLocale(preference?: DevicePreferences['locale']): boolean {
      if (!hostLocaleStore().apply(preference)) return false
      trayHost.refreshTrayChrome()
      refreshApplicationMenu()
      host.publishSessionHostLocale()
      deps.state.mainWindow?.webContents.send('window-chrome:labels-changed', hostCopy().windowChrome)
      host.tellHostPresentationChanged()
      return true
    },
    // Startup and subsequent settings updates share the native preference source.
    applyDevicePreferences({ theme, locale, trayBadge }: DevicePreferences) {
      applyNativeThemePreference(process.platform, nativeTheme, theme)
      host.applyHostLocale(locale)
      trayHost.setTrayBadgeEnabled(trayBadge)
    },
    currentHostLocale: () => hostLocaleStore().current(),
    hostPresentationListeners,
    tellHostPresentationChanged() {
      for (const listener of hostPresentationListeners) listener()
    },
  }
  // An account's process of the desktop: its window is drawn differently now. Before startup installed the language, the
  // install itself reads what the window said.
  onWindowAppearance(() => {
    if (hostLocaleInstalled() && !host.applyHostLocale()) host.tellHostPresentationChanged()
  })
  return host
}
