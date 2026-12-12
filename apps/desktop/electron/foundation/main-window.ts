import { BrowserWindow } from 'electron'

let _window: BrowserWindow | null = null

/** The window ipc-bridge's setMainWindow registered, as stored (may be destroyed); elsewhere use getMainWindow. */
export { _window as registeredMainWindow }

/** Only ipc-bridge writes it: setMainWindow, and its `closed` handler. */
export function setRegisteredMainWindow(win: BrowserWindow | null): void {
  _window = win
}

/** The actual application host registered by main.ts; never infer it from window enumeration order. */
export function getMainWindow(): BrowserWindow | null {
  return _window && !_window.isDestroyed() ? _window : null
}

/**
 * The window a dialog or menu asked for by `asker`'s page belongs on. Pop-out windows (aux-window.ts) are drawn by the
 * main window's page, so whatever the person presses in one reaches the main process from the main window; the pop-out
 * it opened that has the system focus is where they pressed it. Put on the main window instead, a dialog raises the main
 * window over that pop-out and leaves it behind.
 */
export function dialogWindowFor(asker: BrowserWindow | null): BrowserWindow | null {
  if (!asker) return null
  const focused = BrowserWindow.getFocusedWindow()
  if (!focused || focused === asker) return asker
  return focused.webContents.opener === asker.webContents.mainFrame ? focused : asker
}
