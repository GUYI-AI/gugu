import type { BrowserWindow, Rectangle } from 'electron'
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

type Before = { bounds: Rectangle; maximized: boolean }

let managed: { state: MainWindowState; window: BrowserWindow; before: () => Before } | null = null

/** The store follows the window's moves and resizes from now on; `saveMainWindowState` writes what it has. */
export function manageMainWindowState(state: MainWindowState, window: BrowserWindow): void {
  state.manage(window)
  // A page's fullscreen fills the screen as simple fullscreen (page-fullscreen.ts), and there Electron reads the window
  // as maximized; the person's own window is the one from before. It is taken here at each move and resize, as they
  // happen: the store samples 100 ms after the last one, so a window resized or moved to another display just before a
  // video went fullscreen would be saved as it was before that.
  let before: Before = { bounds: { x: state.x, y: state.y, width: state.width, height: state.height }, maximized: window.isMaximized() }
  const follow = () => {
    if (window.isSimpleFullScreen()) return
    const maximized = window.isMaximized()
    before = { maximized, bounds: maximized || window.isMinimized() ? before.bounds : window.getBounds() }
  }
  window.on('resize', follow)
  window.on('move', follow)
  managed = { state, window, before: () => before }
}

/**
 * @@@window-state-save — written once, as the app quits (main.ts before-quit, with the other durable storage).
 * The store writes its file itself only when the window is closed, and quitting never closes it: before-quit stops
 * the runtime and ends in `process.reallyExit` (runtime-quit.ts), and closing the window only hides it to the tray.
 * So the file was never written, and every launch restored the state of some long-ago run — a window maximized then
 * came up maximized over old, smaller bounds each time.
 *
 * Quitting while a page fills the screen saves the window as it was before (its bounds and maximized state), not the
 * screen-sized, "maximized" window of the moment.
 */
export function saveMainWindowState(): void {
  if (!managed || managed.window.isDestroyed()) return
  const { state, window } = managed
  if (!window.isSimpleFullScreen()) return state.saveState(window)
  const { bounds, maximized } = managed.before()
  // Everything the store reads from a window (electron-window-state updateState).
  const before = {
    getBounds: () => bounds,
    isMaximized: () => maximized,
    isMinimized: () => false,
    isFullScreen: () => false,
  }
  state.saveState(before as unknown as SavedWindow)
}
