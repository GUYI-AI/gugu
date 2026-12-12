import { desktopIpc } from '@/platform/desktopIpc';
import { AUX_WINDOW_FOCUS } from '@shared/aux-window';

/**
 * Bring a window that is already open to the front, with the system focus. Chromium's Window.focus does not reliably
 * raise an existing native window (a pop-out left behind the main window stays behind it), so the desktop asks the
 * main process to show and focus it.
 */
export function raiseWindow(target: Window): void {
  const ipc = desktopIpc();
  if (ipc) void ipc.invoke(AUX_WINDOW_FOCUS, target.name);
  else target.focus();
}
