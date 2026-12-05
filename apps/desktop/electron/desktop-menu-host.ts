import type { BrowserWindow } from 'electron'
import { menuCloseChannel, menuOpenSettingsChannel } from '@shared/events/appEvents'
import type { AppSettings } from '../src/session/shared/core/app-settings'
import { applyApplicationMenu } from './app-menu'
import { isDevtoolsLocked } from './devtools-lock'
import { hostCopy } from './host-locale-store'
import type { createMenuCloseRouting } from './menu-close-routing'

interface DesktopMenuHostDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null }>
  focusMainWindow: () => void
  menuCloseRouting: ReturnType<typeof createMenuCloseRouting>
}

export function createDesktopMenuHost(deps: DesktopMenuHostDeps) {
  const { focusMainWindow, menuCloseRouting } = deps
  let menuKeyboard: AppSettings['keyboard'] | undefined

  /** 应用菜单跟着宿主语言走(「设置…」是自己的字,换语言要重装一次)。 */
  function refreshApplicationMenu(): void {
    applyApplicationMenu({
      locked: isDevtoolsLocked(),
      settingsLabel: hostCopy().appMenu.settings,
      keyboard: menuKeyboard,
      // 设置是会话页那边的弹窗(product spec):主窗收在托盘里也先拉出来,再叫它打开。
      // ⌘W / 菜单「关闭」:主窗交给渲染层的快捷键登记(有页签关页签,没有才关窗);别的窗口照旧直接关。
      closeFromMenu: (window, tabFirst) => {
        const main = deps.state.mainWindow && !deps.state.mainWindow.isDestroyed() ? deps.state.mainWindow : null
        menuCloseRouting.route(window, main, () => main?.webContents.send(menuCloseChannel.name, tabFirst), () => window?.close())
      },
      openSettings: () => {
        if (!deps.state.mainWindow || deps.state.mainWindow.isDestroyed()) return
        focusMainWindow()
        deps.state.mainWindow.webContents.send(menuOpenSettingsChannel.name)
      },
    })
  }

  function keyboardChanged(keyboard: AppSettings['keyboard']): void {
    menuKeyboard = keyboard
    refreshApplicationMenu()
  }

  return { refresh: refreshApplicationMenu, keyboardChanged }
}
