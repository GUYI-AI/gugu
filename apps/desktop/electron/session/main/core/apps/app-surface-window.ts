// @@@app-surface-window — accounts in their own processes: an App's program runs with the account, and its small window
// (Computer Use's bar on the window it works) can only be opened by this computer's window. The account's process keeps
// the surface, whose it is and when it ends (installed-app-surfaces.ts); the window opens it, moves it and closes it.
// What the person presses in it goes to the account's process as every App page's call does (`appSurfacePost`).
import type { AppSurfaceOptions, AppSurfaceUpdate } from '@shared/extensions/app-surface';
import type { AppSurfaceNative, OpenAppSurface } from './installed-app-surfaces';
import { log } from '@main/lib/logger';
import { lendTo } from '../lent-to-account';

type Shown = { shown: boolean; reason?: string };
export type AppSurfaceRequest =
  | { op: 'screen'; args: unknown }
  | { op: 'otherWindowsInUse' }
  | { op: 'open'; id: string; extensionId: string; sessionId: string; options: AppSurfaceOptions }
  | { op: 'update'; id: string; update: AppSurfaceUpdate }
  | { op: 'closed' | 'close'; id: string };
type SurfaceWindow = (request: AppSurfaceRequest) => Promise<unknown>;

/** Set in an account's process of this computer only. */
let surfaceWindow: SurfaceWindow | null = null;
export function setAppSurfaceWindow(call: SurfaceWindow | null): void { surfaceWindow = call; }
export const appSurfaceWindow = (): SurfaceWindow | null => surfaceWindow;

/** Before each Computer Use call, a look or an action, an agent's or its page's: see `keepCoveredWindowsDrawn`. */
export async function otherWindowsInUse(): Promise<void> {
  if (process.platform !== 'darwin' || !surfaceWindow && process.env.GUGU_SERVER_MODE === '1') return;
  try { await (surfaceWindow ?? (request => answerAppSurfaceRequest(request, '')))({ op: 'otherWindowsInUse' }); }
  catch (error) { log.warn('Windows covered by Gugu may show old pictures', { error: String(error) }); }
}

/** In the account's process: the surface `window` holds for it. */
export async function openSurfaceInWindow(window: SurfaceWindow, { id, extensionId, sessionId, options, signal, closed }: Parameters<OpenAppSurface>[0]): Promise<AppSurfaceNative> {
  const close = () => { void window({ op: 'close', id }).catch(() => { /* The window is gone, and its surface with it. */ }); };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    let state = await window({ op: 'open', id, extensionId, sessionId, options }) as Shown & { pageId: number };
    // Answers when the window has closed it; fails when the window is gone, and its surface with it.
    void window({ op: 'closed', id }).then(() => closed('App surface page closed'), () => closed('This computer\'s window is gone'));
    return { pageId: state.pageId, shown: () => state.shown, reason: () => state.reason, close,
      async update(update) { state = { pageId: state.pageId, ...await window({ op: 'update', id, update }) as Shown }; } };
  } finally { signal.removeEventListener('abort', close); }
}

type Held = { native: Promise<AppSurfaceNative>; gone: PromiseWithResolvers<void>; giveBack(): Promise<void> };
const held = new Map<string, Held>();
const shownNow = (native: AppSurfaceNative): Shown => { const reason = native.reason?.(); return { shown: native.shown(), ...(reason ? { reason } : {}) }; };

/** In the window: what its account's process asks about its Apps' surfaces. */
export async function answerAppSurfaceRequest(request: AppSurfaceRequest, account: string): Promise<unknown> {
  switch (request.op) {
    case 'screen': return (await import('./app-surface-host')).appSurfaceScreen(request.args);
    case 'otherWindowsInUse': return (await import('./app-surface-host')).keepCoveredWindowsDrawn();
    case 'open': {
      const { id, extensionId, sessionId, options } = request;
      const lifetime = new AbortController(), gone = Promise.withResolvers<void>();
      const giveBack = lendTo(account, async () => {
        held.delete(id);
        lifetime.abort(new Error('The App surface was given back'));
        gone.resolve();
        (await native.catch(() => undefined))?.close();
      });
      const native = (await import('./app-bridge')).openAppSurfaceHere({ id, extensionId, sessionId, options, signal: lifetime.signal, closed: () => { void giveBack(); } });
      held.set(id, { native, gone, giveBack });
      try { const opened = await native; return { pageId: opened.pageId, ...shownNow(opened) }; }
      catch (error) { await giveBack(); throw error; }
    }
    case 'update': {
      const native = await held.get(request.id)?.native;
      if (!native) throw new Error('App surface window closed');
      await native.update(request.update);
      return shownNow(native);
    }
    case 'closed': await held.get(request.id)?.gone.promise; return null;
    case 'close': await held.get(request.id)?.giveBack(); return null;
  }
}
