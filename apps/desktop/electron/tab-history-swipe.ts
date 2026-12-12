import { BrowserWindow, webContents, type BrowserWindow as Window } from 'electron';

/** Native swipes navigate the focused window without synthesizing a configurable chord.
 * Electron's swipe event requires the OS's two-or-three-finger page swipe setting;
 * wheel scrolling is never classified or intercepted as navigation.
 * https://www.electronjs.org/docs/latest/api/browser-window#event-swipe-macos
 */
export function attachTabHistorySwipe(window: Window, host = window, frameName = ''): void {
  window.on('swipe', (_event, direction) => {
    if (direction !== 'left' && direction !== 'right') return;
    const target = webContents.getFocusedWebContents();
    if (!target || target.isDestroyed() || BrowserWindow.fromWebContents(target) !== window) return;
    if (!host.isDestroyed()) host.webContents.send('window:tab-history-swipe', { frameName, direction });
  });
}
