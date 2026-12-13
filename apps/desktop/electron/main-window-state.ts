import type { BrowserWindow } from 'electron'
import windowStateStore from 'electron-window-state'

/**
 * The main window's saved bounds and maximized state, restored on launch.
 *
 * Full screen is not restored (#1641). The store would call `setFullScreen(true)` on the window before it is
 * shown; on macOS with several displays and separate Spaces that transition can fail half way, leaving a
 * window with full-screen geometry outside a full-screen Space, its top under the menu bar. Launching as a
 * normal window at the saved bounds avoids the half-entered state; the user re-enters full screen when wanted.
 */
export function openMainWindowState(defaults: { defaultWidth: number; defaultHeight: number }) {
  return windowStateStore({ ...defaults, fullScreen: false })
}

type MainWindowState = ReturnType<typeof openMainWindowState>
type SavedWindow = Parameters<MainWindowState['saveState']>[0]

let managed: { state: MainWindowState; window: BrowserWindow; maximized: () => boolean } | null = null

/** The store follows the window's moves and resizes from now on; `saveMainWindowState` writes what it has. */
export function manageMainWindowState(state: MainWindowState, window: BrowserWindow): void {
  state.manage(window)
  // A page's fullscreen fills the screen as simple fullscreen (page-fullscreen.ts), and there Electron reads the window
  // as maximized; the person's own maximized state is the one from before.
  let maximized = window.isMaximized()
  window.on('resize', () => { if (!window.isSimpleFullScreen()) maximized = window.isMaximized() })
  managed = { state, window, maximized: () => maximized }
}

/**
 * @@@window-state-save — written once, as the app quits (main.ts before-quit, with the other durable storage).
 * The store writes its file itself only when the window is closed, and quitting never closes it: before-quit stops
 * the runtime and ends in `process.reallyExit` (runtime-quit.ts), and closing the window only hides it to the tray.
 * So the file was never written, and every launch restored the state of some long-ago run — a window maximized then
 * came up maximized over old, smaller bounds each time.
 *
 * Quitting while a page fills the screen saves the window as it was before: the bounds the store last followed and
 * the maximized state from before, not the screen-sized, "maximized" window of the moment.
 */
export function saveMainWindowState(): void {
  if (!managed || managed.window.isDestroyed()) return
  const { state, window, maximized } = managed
  if (!window.isSimpleFullScreen()) return state.saveState(window)
  const before = {
    getBounds: () => ({ x: state.x, y: state.y, width: state.width, height: state.height }),
    isMaximized: maximized,
    isMinimized: () => false,
    isFullScreen: () => false,
  }
  state.saveState(before as unknown as SavedWindow)
}
