// @@@task-page-window — accounts in their own processes: the account's process knows which of a session's pages are
// worked (held through `js`, or leased to an App), the window holds those pages. The window draws the pictures. For its
// own renderer they stay in the window; a viewer elsewhere (a phone, another computer) is reached through the account's
// process, which hears what that viewer is sent (window-resource.ts).
import { events, nativeSessionScreen } from '../session-extension-services';
import { liveWindowPacketChannel, liveWindowPageStateChannel } from '@shared/events/liveWindowEvents';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import { log } from '@main/lib/logger';
import type { ProjectionRelay } from '@shared/extensions/projection-remote-rpc';
import { sessionAppPageForScreen, sessionTaskPage } from './session-app-page-host';
import { absent } from '../../../../foundation/server/window-calls';
import { openInWindow, windowResources, RESOURCE_GONE, type ResourceRequest } from '../window-resource';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { ProjectionInputFailure } from '../app-pages/projection-input';

type Watch = { sessionId: string; elsewhere?: { presentation: boolean; relay?: ProjectionRelay | null } };
export type TaskPageRequest = { op: 'title'; sessionId: string } | ResourceRequest<Watch>;
/** What a viewer elsewhere is sent. */
type Sent = { packet: ProjectionHostPacket } | { state: SessionAppPageState };
type Elsewhere = { presentation: boolean; relay?: ProjectionRelay | null; send(packet: ProjectionHostPacket): void; state(state: SessionAppPageState): void };
type TaskPageWindow = (request: TaskPageRequest) => Promise<unknown>;
/** An input the page did not take. Answered as a value: of a thrown error the link keeps only the code and the message. */
type Failed = Pick<ProjectionInputFailure, 'message' | 'uncertain' | 'outcome'>;

/** The window, where it holds the session's page. */
const windowHolding = (sessionId: string): TaskPageWindow | null => sessionTaskPage(sessionId) ? windowAsker('taskPage') : null;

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

/**
 * The viewer of a task's pages, which the window holds; null where this process holds them itself. It is asked whether or
 * not the task works a page now: the watch follows the task from one to the next (@@@follows-the-task).
 */
export async function watchTaskPageInWindow(watchId: string, sessionId: string, elsewhere?: Elsewhere) {
  const window = windowAsker('taskPage');
  if (!window) return null;
  let closed = false, generation: string | undefined;
  const watch = await openInWindow(window, { sessionId, ...(elsewhere ? { elsewhere: { presentation: elsewhere.presentation, relay: elsewhere.relay } } : {}) }, {
    id: watchId,
    hear: (sent: Sent) => {
      if (closed || !elsewhere) return;
      if ('state' in sent) return elsewhere.state(sent.state);
      generation = sent.packet.generation; elsewhere.send(sent.packet);
    },
  });
  const unwatch = () => {
    closed = true;
    void watch.release().catch(() => { /* The window is gone, and its picture with it. */ });
  };
  if (elsewhere) {
    // The window gave the picture up, or is gone: the viewer is told, as one that only stops looks like a still page.
    const over = () => { if (!closed && generation) elsewhere.send({ type: 'state', generation, state: 'closed' }); };
    void watch.ended().then(over, (error: unknown) => {
      if (!closed) log.warn('A task page picture stopped coming from the window', { error: String(error) });
      over();
    });
  }
  return {
    receive: async (packet: unknown) => {
      // No answer at all: the window may have acted before its link went.
      const failed = await watch.call('send', packet).catch((error: unknown) => {
        throw new ProjectionInputFailure(error instanceof Error ? error.message : String(error),
          (error as { code?: unknown }).code !== RESOURCE_GONE);
      }) as Failed | null;
      if (failed) throw new ProjectionInputFailure(failed.message, failed.uncertain, failed.outcome);
    },
    control: async (control: SessionAppPageControl) => await watch.call('control', control) as SessionAppPageControlResult,
    close: unwatch,
  };
}

const pictures = windowResources<Watch, Sent>('This live picture is not watched', async ({ sessionId, elsewhere }, { id: watchId, signal, say }) => {
  const viewer = await (await nativeSessionScreen())(sessionId, shown => sessionAppPageForScreen(sessionId, shown),
    packet => { if (signal.aborted) return; if (elsewhere) say({ packet }); else events.emit(liveWindowPacketChannel, { watchId, packet }); },
    state => { if (signal.aborted) return; if (elsewhere) say({ state }); else events.emit(liveWindowPageStateChannel, { watchId, state }); },
    elsewhere?.presentation ?? true, elsewhere?.relay);
  return {
    methods: {
      control: (control: SessionAppPageControl) => viewer.control(control),
      async send(packet: unknown): Promise<Failed | null> {
        try {
          await viewer.receive(packet);
          return null;
        } catch (error) {
          const input = error instanceof ProjectionInputFailure ? error : undefined;
          return { message: error instanceof Error ? error.message : String(error),
            uncertain: input?.uncertain === true, outcome: input?.outcome };
        }
      },
    },
    close: () => viewer.close(),
  };
});

/** In the window: what its account's process asks about a session's page. */
export async function answerTaskPageRequest(request: TaskPageRequest, account: string): Promise<unknown> {
  return request.op === 'title' ? taskPageTitle(request.sessionId) : pictures(request, account);
}
