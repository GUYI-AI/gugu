// @@@task-page-window — accounts in their own processes: the account's process knows which of a session's pages are
// worked (held through `js`, or leased to an App), the window holds those pages. The window draws the pictures. For its
// own renderer they stay in the window; a viewer elsewhere (a phone, another computer) is reached through the account's
// process, which fetches what that viewer is sent (`next`).
import { events, nativeSessionScreen } from '../session-extension-services';
import { liveWindowPacketChannel, liveWindowPageStateChannel } from '@shared/events/liveWindowEvents';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import { log } from '@main/lib/logger';
import { sessionAppPageForScreen, sessionTaskPage } from './session-app-page-host';
import { absent } from './app-window-link';
import { lendTo } from '../lent-to-account';
import { ProjectionInputFailure } from '../app-pages/projection-input';

export type TaskPageRequest =
  | { op: 'title'; sessionId: string }
  | { op: 'watch'; watchId: string; sessionId: string; elsewhere?: { presentation: boolean } }
  | { op: 'send'; watchId: string; packet: unknown }
  | { op: 'control'; watchId: string; control: SessionAppPageControl }
  | { op: 'next' | 'unwatch'; watchId: string };
/** What a viewer elsewhere is sent. */
type Sent = { packet: ProjectionHostPacket } | { state: SessionAppPageState };
type Elsewhere = { presentation: boolean; send(packet: ProjectionHostPacket): void; state(state: SessionAppPageState): void };
type TaskPageWindow = (request: TaskPageRequest) => Promise<unknown>;
/** An input the page did not take. Answered as a value: of a thrown error the link keeps only the code and the message. */
type Failed = Pick<ProjectionInputFailure, 'message' | 'uncertain' | 'outcome'>;

/** Set in an account's process of this computer only. */
let taskPageWindow: TaskPageWindow | null = null;
export function setTaskPageWindow(call: TaskPageWindow | null): void { taskPageWindow = call; }

/** The window, where it holds the session's page. */
const windowHolding = (sessionId: string): TaskPageWindow | null => sessionTaskPage(sessionId) ? taskPageWindow : null;

/** The title of the session's page; null while it has none to show. */
export async function taskPageTitle(sessionId: string): Promise<string | null> {
  const window = windowHolding(sessionId);
  if (window) {
    try { return await window({ op: 'title', sessionId }) as string | null; }
    catch (error) { if (absent(error)) return null; throw error; }
  }
  const page = await sessionAppPageForScreen(sessionId);
  return page && !page.isDestroyed() ? page.state().title : null;
}

/** The viewer of a page the window holds; null for a page this process holds itself. */
export async function watchTaskPageInWindow(watchId: string, sessionId: string, elsewhere?: Elsewhere) {
  const window = windowHolding(sessionId);
  if (!window) return null;
  await window({ op: 'watch', watchId, sessionId, ...(elsewhere ? { elsewhere: { presentation: elsewhere.presentation } } : {}) });
  let closed = false;
  const unwatch = () => {
    closed = true;
    void window({ op: 'unwatch', watchId }).catch(() => { /* The window is gone, and its picture with it. */ });
  };
  if (elsewhere) void passOn(window, watchId, elsewhere, () => closed, unwatch);
  return {
    receive: async (packet: unknown) => {
      // No answer at all: the window may have acted before its link went.
      const failed = await window({ op: 'send', watchId, packet }).catch((error: unknown) => {
        throw new ProjectionInputFailure(error instanceof Error ? error.message : String(error), true);
      }) as Failed | null;
      if (failed) throw new ProjectionInputFailure(failed.message, failed.uncertain, failed.outcome);
    },
    control: async (control: SessionAppPageControl) =>
      await window({ op: 'control', watchId, control }) as SessionAppPageControlResult,
    close: unwatch,
  };
}

/** What the window draws for a viewer elsewhere, handed on until the watch ends. */
async function passOn(window: TaskPageWindow, watchId: string, to: Elsewhere, closed: () => boolean, unwatch: () => void): Promise<void> {
  let generation: string | undefined;
  try {
    while (!closed()) {
      const sent = await window({ op: 'next', watchId }) as Sent[] | null;
      if (!sent) return;
      for (const one of sent) {
        if (closed()) return;
        if ('state' in one) to.state(one.state);
        else {
          generation = one.packet.generation; to.send(one.packet);
          // The page went away. The viewer is not asked to close a picture that ended, so the window is told here.
          if (one.packet.type === 'state' && one.packet.state === 'closed') return unwatch();
        }
      }
    }
  } catch (error) {
    if (closed()) return;
    log.warn('A task page picture stopped coming from the window', { error: String(error) });
    // The viewer is told: a picture that only stops looks like a page that stands still.
    if (generation) to.send({ type: 'state', generation, state: 'closed' });
  }
}

type Viewer = {
  receive(packet: unknown): Promise<void>; control(control: SessionAppPageControl): Promise<SessionAppPageControlResult>;
  close(): void | Promise<void>;
};
const shown = new Map<string, { viewer: Promise<Viewer>; giveBack(): Promise<void>; next?(): Promise<Sent[]> }>();

/** What waits for a viewer elsewhere until the account's process asks for it. */
function outbox() {
  const waiting: Sent[] = [];
  let wake: (() => void) | undefined, ended = false;
  return {
    put(sent: Sent) { waiting.push(sent); wake?.(); },
    end() { ended = true; wake?.(); },
    async next(): Promise<Sent[]> {
      if (!waiting.length && !ended) await new Promise<void>(resolve => { wake = resolve; });
      return waiting.splice(0);
    },
  };
}

/** In the window: what its account's process asks about a session's page. */
export async function answerTaskPageRequest(request: TaskPageRequest, account: string): Promise<unknown> {
  switch (request.op) {
    case 'title': return taskPageTitle(request.sessionId);
    case 'watch': {
      const { watchId, sessionId, elsewhere } = request;
      await shown.get(watchId)?.giveBack();
      const out = elsewhere ? outbox() : undefined;
      const current = () => shown.get(watchId)?.viewer === viewer;
      const viewer: Promise<Viewer> = (async () => (await nativeSessionScreen())(sessionId, () => sessionAppPageForScreen(sessionId),
        packet => { if (!current()) return; if (out) out.put({ packet }); else events.emit(liveWindowPacketChannel, { watchId, packet }); },
        state => { if (!current()) return; if (out) out.put({ state }); else events.emit(liveWindowPageStateChannel, { watchId, state }); },
        elsewhere?.presentation ?? true))();
      const giveBack = lendTo(account, async () => {
        if (current()) shown.delete(watchId);
        out?.end();
        (await viewer.catch(() => undefined))?.close();
      });
      shown.set(watchId, { viewer, giveBack, ...(out ? { next: out.next } : {}) });
      try { await viewer; } catch (error) { await giveBack(); throw error; }
      return null;
    }
    case 'next': return await shown.get(request.watchId)?.next?.() ?? null;
    case 'control': {
      const watched = shown.get(request.watchId);
      if (!watched) throw new Error('This live picture is not watched');
      return await (await watched.viewer).control(request.control);
    }
    case 'send': {
      try {
        const watched = shown.get(request.watchId);
        if (!watched) throw new Error('This live picture is not watched');
        await (await watched.viewer).receive(request.packet);
        return null;
      } catch (error) {
        const input = error instanceof ProjectionInputFailure ? error : undefined;
        return { message: error instanceof Error ? error.message : String(error),
          uncertain: input?.uncertain === true, outcome: input?.outcome } satisfies Failed;
      }
    }
    case 'unwatch': await shown.get(request.watchId)?.giveBack(); return null;
  }
}
