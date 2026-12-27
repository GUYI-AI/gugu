// @@@app-surface-window — accounts in their own processes: an App's program runs with the account, and its small window
// (Computer Use's bar on the window it works) can only be opened by this computer's window. The account's process keeps
// the surface, whose it is and when it ends (installed-app-surfaces.ts); the window opens it, moves it and closes it.
// What the person presses in it goes to the account's process as every App page's call does (`appSurfacePost`).
import type { AppSurfaceOptions } from '@shared/extensions/app-surface';
import type { AppSurfaceNative, OpenAppSurface } from './installed-app-surfaces';
import { openInWindow, type ResourceRequest } from '../window-resource';
import { log } from '@main/lib/logger';
import { screenOf } from '../../../../../shared/device-kind';

export type Shown = { shown: boolean; reason?: string };
export type AppSurface = { extensionId: string; sessionId: string; options: AppSurfaceOptions };
export type AppSurfaceRequest =
  | { op: 'screen'; args: unknown }
  | { op: 'otherWindowsInUse' }
  | ResourceRequest<AppSurface>;
type SurfaceWindow = (request: AppSurfaceRequest) => Promise<unknown>;

/** Set in an account's process of this computer only. */
let surfaceWindow: SurfaceWindow | null = null;
export function setAppSurfaceWindow(call: SurfaceWindow | null): void { surfaceWindow = call; }
export const appSurfaceWindow = (): SurfaceWindow | null => surfaceWindow;

/** Before each Computer Use call, a look or an action, an agent's or its page's: see `keepCoveredWindowsDrawn`. */
export async function otherWindowsInUse(): Promise<void> {
  if (process.platform !== 'darwin' || screenOf() === 'none') return;
  try {
    if (surfaceWindow) await surfaceWindow({ op: 'otherWindowsInUse' });
    else (await import('./app-covered-windows')).keepCoveredWindowsDrawn();
  } catch (error) { log.warn('Windows covered by Gugu may show old pictures', { error: String(error) }); }
}

/** In the account's process: the surface `window` holds for it. */
export async function openSurfaceInWindow(window: SurfaceWindow, { id, extensionId, sessionId, options, signal, closed }: Parameters<OpenAppSurface>[0]): Promise<AppSurfaceNative> {
  // By id, not by what opening it answers: given up while it still loads, too.
  const close = () => { void window({ op: 'release', id }).catch(() => { /* The window is gone, and its surface with it. */ }); };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const surface = await openInWindow(window, { extensionId, sessionId, options }, { id });
    let state = surface.value as Shown & { pageId: number };
    void surface.ended().then(() => closed('App surface page closed'), () => closed('This computer\'s window is gone'));
    return { pageId: state.pageId, shown: () => state.shown, reason: () => state.reason, close,
      async update(update) { state = { pageId: state.pageId, ...await surface.call('update', update) as Shown }; } };
  } finally { signal.removeEventListener('abort', close); }
}
