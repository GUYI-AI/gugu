import type { BrowserWindow } from 'electron'
import { menuCloseChannel, menuOpenSettingsChannel } from '@shared/events/appEvents'
import type { AppSettings } from '../src/session/shared/core/app-settings'
import { childFrameName } from './aux-window'
import { hostText } from '../shared/host-localization'
import { applyApplicationMenu } from './app-menu'
import { loadNativeControls } from './mac-sidebar-window-controls'
import { isDevtoolsLocked } from './devtools-lock'
import { hostCopy } from './host-locale-store'
import type { createMenuCloseRouting } from './menu-close-routing'

interface DesktopMenuHostDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null }>
  focusMainWindow: () => void
  installedName: () => string | undefined
  menuCloseRouting: ReturnType<typeof createMenuCloseRouting>
}

export function createDesktopMenuHost(deps: DesktopMenuHostDeps) {
  const { focusMainWindow, menuCloseRouting } = deps
  let menuKeyboard: AppSettings['keyboard'] | undefined

  /** Rebuild Settings and any distributor labels when the host locale changes. */
  function refreshApplicationMenu(): void {
    const name = process.platform === 'darwin' ? deps.installedName() : undefined
    const copy = hostCopy().appMenu
    applyApplicationMenu({
      locked: isDevtoolsLocked(),
      settingsLabel: copy.settings,
      productLabels: name ? {
        about: hostText(copy.about, { name }),
        hide: hostText(copy.hide, { name }),
        quit: hostText(copy.quit, { name }),
      } : undefined,
      keyboard: menuKeyboard,
      // 设置是会话页那边的弹窗(product spec):主窗收在托盘里也先拉出来,再叫它打开。
      // The main renderer owns the tabs in its ordinary pop-outs too.
      closeFromMenu: (window, tabFirst) => {
        const main = deps.state.mainWindow && !deps.state.mainWindow.isDestroyed() ? deps.state.mainWindow : null
        const frameName = main && window && window !== main ? childFrameName(main.webContents, window) : undefined
        menuCloseRouting.route(window, main, () => main?.webContents.send(menuCloseChannel.name, { tabFirst, frameName }), () => window?.close(), frameName)
      },
      openSettings: () => {
        if (!deps.state.mainWindow || deps.state.mainWindow.isDestroyed()) return
        focusMainWindow()
        deps.state.mainWindow.webContents.send(menuOpenSettingsChannel.name)
      },
    })
    if (name) loadNativeControls()?.setAppMenuTitle(name)
  }

  function keyboardChanged(keyboard: AppSettings['keyboard']): void {
    menuKeyboard = keyboard
    refreshApplicationMenu()
  }

  return { refresh: refreshApplicationMenu, keyboardChanged }
}
