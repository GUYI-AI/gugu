import { desktopIpc } from '@/platform/desktopIpc';
import { AUX_WINDOW_FOCUS } from '@shared/aux-window';

/** Chromium's Window.focus does not reliably raise an existing native window. */
export function focusConversationWindow(target: Window): void {
  const ipc = desktopIpc();
  if (ipc) void ipc.invoke(AUX_WINDOW_FOCUS, target.name);
  else target.focus();
}
