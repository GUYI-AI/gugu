import { BrowserWindow, Menu, webContents, type BaseWindow, type MenuItem, type MenuItemConstructorOptions } from 'electron'
import type { AppSettings } from '../src/session/shared/core/app-settings'
import { getEffectiveHotkey, sameShortcut } from '../src/session/shared/effective-hotkey'
import { lockedMenuTemplate } from './devtools-lock'
import type { FileZoomCommand } from '../src/session/shared/preview/file-zoom'
import { runWindowMenuCommand } from './window-menu-commands'
import { createLogger } from './lib/logger'

type MenuKeyboard = AppSettings['keyboard']

function acceleratorFor(command: 'app.settings' | 'app.closeWindow' | 'session.tabClose', keyboard?: MenuKeyboard): string | undefined {
  const hotkey = getEffectiveHotkey(command, keyboard)
  return hotkey?.split('+').map(key => {
    if (key === 'Mod') return 'CmdOrCtrl'
    if (key === 'Meta') return process.platform === 'darwin' ? 'Command' : 'Super'
    return key.replace(/^Arrow(Up|Down|Left|Right)$/, '$1')
  }).join('+')
}

/**
 * 应用菜单 —— 咕咕自己定一份,❌ 交给 Electron 的默认菜单。
 *
 * 默认菜单里没有「设置…」:原型(Agent OS 改版)写的是「设置也能用菜单栏『咕咕 → 设置…』或 ⌘,」,
 * mac 上的应用都把它放在应用名那一栏、「关于」下面(Safari、Chrome、VS Code 一样)。所以 mac 的那一栏
 * 照 Electron 44 默认的 appMenu 逐项读回(2026-10-09:关于 / 服务 / 隐藏 / 隐藏其他 / 全部显示 / 退出)
 * 摆出来,只多插这一项;其余各栏照旧用 role,系统自己翻成当下语言。
 *
 * 锁与不锁(devtools-lock.ts)只差「视图」那一栏:锁了没有重载和开发者工具。两种都走这里,
 * 不然「设置…」只在一种包里有。
 *
 * Windows / Linux 没有应用名那一栏:设置在头像菜单里,⌘, 由渲染层的快捷键接(shortcuts.ts 的 settings)。
 */
function applicationMenuTemplate(
  platform: NodeJS.Platform,
  { locked, settingsLabel, openSettings, keyboard }: { keyboard?: MenuKeyboard; locked: boolean; settingsLabel: string; openSettings: () => void },
): MenuItemConstructorOptions[] {
  const appMenu: MenuItemConstructorOptions = {
    role: 'appMenu',
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      // 按下 ⌘, 时 mac 先找菜单里的快捷键,渲染层那条 Mod+, 就收不到了;打开设置是幂等的,两边都接也只开一次。
      { label: settingsLabel, accelerator: acceleratorFor('app.settings', keyboard), click: () => openSettings() },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  }
  if (locked) return lockedMenuTemplate(platform, appMenu)
  return [
    ...(platform === 'darwin' ? [appMenu] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]
}

type MenuTemplate = Array<MenuItemConstructorOptions | MenuItem>
type RoutedMenuCommand = FileZoomCommand | 'selectAll'
type MenuCommandClick = (command: RoutedMenuCommand | 'close', window: BaseWindow | undefined, byAccelerator?: boolean) => void
const COMMAND_ACCELERATORS: Record<RoutedMenuCommand, string> = { zoomIn: 'CmdOrCtrl+Plus', zoomOut: 'CmdOrCtrl+-', resetZoom: 'CmdOrCtrl+0', selectAll: 'CmdOrCtrl+A' }
const routedRoleOf = (role: string | undefined): RoutedMenuCommand | 'close' | null =>
  role?.toLowerCase() === 'selectall' ? 'selectAll' : role?.toLowerCase() === 'zoomin' ? 'zoomIn' : role?.toLowerCase() === 'zoomout' ? 'zoomOut' : role?.toLowerCase() === 'resetzoom' ? 'resetZoom' : role?.toLowerCase() === 'close' ? 'close' : null
const hasRoutedRole = (menu: Menu): boolean => menu.items.some(item => routedRoleOf(item.role) !== null || (item.submenu ? hasRoutedRole(item.submenu) : false))

/**
 * Electron 先把 role 展开成带原生标签的菜单,再按那份菜单写一份新模板:缩放、全选和「关闭」接同一窗口命令入口,
 * 装着它们的那几栏换成新模板项,其余 MenuItem 原样放回。❌ 改已建好的 MenuItem —— 它的 submenu 只读,赋值即抛。
 * 「关闭」(⌘W)不再直接关窗:mac 上菜单先于页面拿到 ⌘W,所以由它交给主窗的快捷键登记,有页签先关页签。
 */
function routeWindowCommandsTemplate(menu: Menu, onCommand: MenuCommandClick, keyboard?: MenuKeyboard): MenuTemplate {
  return menu.items.flatMap((item): Array<MenuItemConstructorOptions | MenuItem> => {
    const command = routedRoleOf(item.role)
    if (command) {
      const click: MenuItemConstructorOptions['click'] = (_item, window, event) => onCommand(command, window, event?.triggeredByAccelerator)
      const shown = { label: item.label, accelerator: command === 'close' ? acceleratorFor('app.closeWindow', keyboard) : COMMAND_ACCELERATORS[command], click }
      // @@@zoom-in-equals - Ctrl+Plus is Ctrl+Shift+= on most keyboards; Ctrl+= is what people press to zoom in, and on
      // Windows and Linux it matched nothing (an App page under it did not zoom). A hidden item gives it the same command.
      // A Mac's menu already takes ⌘= for ⌘+, so there the hidden one stays off.
      return command === 'zoomIn' ? [shown, { label: item.label, accelerator: 'CmdOrCtrl+=', click, visible: false, acceleratorWorksWhenHidden: false }] : [shown]
    }
    if (!item.submenu || !hasRoutedRole(item.submenu)) return [item]
    return [{ ...(item.role ? { role: item.role } : {}), label: item.label, submenu: Menu.buildFromTemplate(routeWindowCommandsTemplate(item.submenu, onCommand, keyboard)) }]
  })
}

/** 装上(或换语言后重装)应用菜单。要在 app ready **之后**调 —— 菜单是原生资源,ready 前设在部分平台无效。 */
export function applyApplicationMenu(options: Parameters<typeof applicationMenuTemplate>[1] & { closeFromMenu: (window: BaseWindow | undefined, tabFirst: boolean) => void }): void {
  const log = createLogger('app-menu')
  const native = Menu.buildFromTemplate(applicationMenuTemplate(process.platform, options))
  Menu.setApplicationMenu(Menu.buildFromTemplate(routeWindowCommandsTemplate(native, (command, window, byAccelerator) => {
    if (command === 'close') {
      const tabFirst = !byAccelerator || sameShortcut(getEffectiveHotkey('session.tabClose', options.keyboard), getEffectiveHotkey('app.closeWindow', options.keyboard))
      options.closeFromMenu(window, tabFirst)
      return
    }
    if (window instanceof BrowserWindow) {
      const contents = command === 'selectAll' ? webContents.getFocusedWebContents() ?? window.webContents : window.webContents
      void runWindowMenuCommand(command, { contents, window }).catch(error => log.error({ error }, 'Window menu command failed'))
    }
  }, options.keyboard)))
}
