// @@@task-page-window — accounts in their own processes: the account's process knows which of a session's pages the
// agent works (held-task-page.ts), the window holds that page. The window draws the live window's picture of it and sends
// the frames to its own renderer, so no picture crosses the link; the account's process only asks for it and gives it up.
import { events, nativeSessionScreen } from '../session-extension-services';
import { liveWindowPacketChannel, liveWindowPageStateChannel } from '@shared/events/liveWindowEvents';
import { sessionAppPageForScreen } from './session-app-page-host';
import { absent } from './app-window-link';
import { heldTaskPage } from '../browser/held-task-page';

export type TaskPageRequest =
  | { op: 'title'; sessionId: string }
  | { op: 'watch'; watchId: string; sessionId: string }
  | { op: 'send'; watchId: string; packet: unknown }
  | { op: 'unwatch'; watchId: string };
type TaskPageWindow = (request: TaskPageRequest) => Promise<unknown>;

/** Set in an account's process of this computer only. */
let taskPageWindow: TaskPageWindow | null = null;
export function setTaskPageWindow(call: TaskPageWindow | null): void { taskPageWindow = call; }

/** Where the window holds the page: one held through `js`, of an account in its own process. An App's page stays here. */
const windowHolding = (sessionId: string): TaskPageWindow | null => heldTaskPage(sessionId) ? taskPageWindow : null;

/**
 * The title of the session's page; null while it has none to show. A viewer elsewhere (a phone, another computer) has
 * none of a page the window holds: it cannot be drawn for them yet.
 */
export async function taskPageTitle(sessionId: string, inWindow = true): Promise<string | null> {
  const window = windowHolding(sessionId);
  if (window) {
    if (!inWindow) return null;
    try { return await window({ op: 'title', sessionId }) as string | null; }
    catch (error) { if (absent(error)) return null; throw error; }
  }
  const page = await sessionAppPageForScreen(sessionId);
  return page && !page.isDestroyed() ? page.state().title : null;
}

/** The viewer of a page the window holds; null for a page this process holds itself. */
export async function watchTaskPageInWindow(watchId: string, sessionId: string) {
  const window = windowHolding(sessionId);
  if (!window) return null;
  await window({ op: 'watch', watchId, sessionId });
  return {
    receive: async (packet: unknown) => { await window({ op: 'send', watchId, packet }); },
    close: () => { void window({ op: 'unwatch', watchId }).catch(() => { /* The window is gone, and its picture with it. */ }); },
  };
}

type Viewer = { receive(packet: unknown): Promise<void>; close(): void };
const shown = new Map<string, Promise<Viewer>>();

async function unshow(watchId: string): Promise<void> {
  const viewer = shown.get(watchId);
  shown.delete(watchId);
  (await viewer?.catch(() => undefined))?.close();
}

/** The window shows another account now: the process that asked can no longer give its pictures up. */
export function unshowTaskPages(): void {
  for (const watchId of [...shown.keys()]) void unshow(watchId);
}

/** In the window: what its account's process asks about a session's page. */
export async function answerTaskPageRequest(request: TaskPageRequest): Promise<unknown> {
  switch (request.op) {
    case 'title': return taskPageTitle(request.sessionId);
    case 'watch': {
      const { watchId, sessionId } = request;
      await unshow(watchId);
      const viewer = (async () => (await nativeSessionScreen())(sessionId, () => sessionAppPageForScreen(sessionId),
        packet => { if (shown.get(watchId) === viewer) events.emit(liveWindowPacketChannel, { watchId, packet }); },
        state => { if (shown.get(watchId) === viewer) events.emit(liveWindowPageStateChannel, { watchId, state }); }, true))();
      shown.set(watchId, viewer);
      try { await viewer; } catch (error) { if (shown.get(watchId) === viewer) shown.delete(watchId); throw error; }
      return null;
    }
    case 'send': {
      const viewer = shown.get(request.watchId);
      if (!viewer) throw new Error('This live picture is not watched');
      await (await viewer).receive(request.packet);
      return null;
    }
    case 'unwatch': await unshow(request.watchId); return null;
  }
}
