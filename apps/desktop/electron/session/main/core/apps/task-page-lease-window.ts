// @@@task-page-lease-window — accounts in their own processes: an App's program runs in the account's process, the tab it
// borrows is in the window, and so is its page. The window leases the page with the code a single process uses
// (session-app-page-host.ts) and draws it inside the App (`pages.mount` is the App page's call, answered there). The
// account's process holds a `SessionAppPageNative` that stands for it (window-resource.ts carries both ways).
import type { PageProtocol } from '../browser/page-protocol';
import type { SessionAppPagePresentation } from '@shared/extensions/session-app-page-protocol';
import type { SessionAppPageNative } from './app-session-app-pages';
import { absent } from './app-window-link';
import { openInWindow, windowResources, type ResourceRequest } from '../window-resource';
import { log } from '@main/lib/logger';

type TaskPage = { appId: string; sessionId: string; browserId: string };
export type TaskPageLeaseRequest = ResourceRequest<TaskPage>;
type LeaseEvent =
  | { type: 'message'; method: string; params: Record<string, unknown>; sessionId?: string }
  | { type: 'presentation'; value: SessionAppPagePresentation | null }
  | { type: 'closed'; reason: string };
type Opened = { title: string; url: string; presentation: SessionAppPagePresentation | null };
type Send = { maintain: boolean; method: string; params?: Record<string, unknown>; frame?: string };
type LeaseWindow = (request: TaskPageLeaseRequest) => Promise<unknown>;

/** Set in an account's process of this computer only. */
let leaseWindow: LeaseWindow | null = null;
export function setTaskPageLeaseWindow(call: LeaseWindow | null): void { leaseWindow = call; }
export const taskPageLeaseWindow = (): LeaseWindow | null => leaseWindow;

/** In the account's process: the page of that tab, leased by the window. */
export async function borrowTaskPageInWindow(
  window: LeaseWindow, page: TaskPage,
): Promise<Omit<SessionAppPageNative, 'projectId' | 'closePage' | 'mount'>> {
  const messages = new Set<Parameters<PageProtocol['onMessage']>[0]>();
  const closures = new Set<(reason: string) => void>();
  const presentations = new Set<(value: SessionAppPagePresentation | null) => void>();
  let closed: string | undefined, attached = false, listening = false;
  let presentation: SessionAppPagePresentation | null = null;
  const report = (what: string) => (error: unknown) => log.warn(what, { error: String(error) });
  const end = (reason: string) => {
    if (closed !== undefined) return;
    closed = reason;
    for (const listener of closures) listener(reason);
    closures.clear(); messages.clear(); presentations.clear();
  };
  const lease = await openInWindow(window, page, { hear: (event: LeaseEvent) => {
    if (event.type === 'closed') end(event.reason);
    else if (event.type === 'message') for (const listener of messages) listener(event.method, event.params, event.sessionId);
    else {
      presentation = event.value;
      for (const listener of presentations) listener(presentation);
    }
  } });
  const opened = lease.value as Opened;
  presentation = opened.presentation;
  void lease.ended().then(() => end('The task page lease ended'), (error: unknown) => {
    if (!absent(error)) log.warn('A task page in the window stopped answering', { error: String(error) });
    end(absent(error) ? 'The window that held the page is gone' : String(error));
  });

  const send = (maintain: boolean): PageProtocol['send'] => async (method, params, frame, signal) => {
    signal?.throwIfAborted();
    if (closed !== undefined) throw new Error(closed);
    attached = true;
    return lease.call('send', { maintain, method, params, frame } satisfies Send, signal);
  };
  const protocol: PageProtocol = {
    get attached() { return attached && closed === undefined; },
    send: send(false),
    maintain: send(true),
    onMessage(listener) {
      if (closed === undefined) {
        messages.add(listener);
        if (!listening) {
          listening = true;
          void lease.tell('listen').catch(report('The window did not start reporting what a task page says'));
        }
      }
      return () => { messages.delete(listener); };
    },
    onClose(listener) {
      if (closed !== undefined) listener(closed); else closures.add(listener);
      return () => { closures.delete(listener); };
    },
    close: (reason = 'the browser connection was closed') => end(reason),
  };
  return {
    id: lease.id, title: opened.title, url: opened.url, protocol,
    cleanup: () => lease.tell('cleanup'),
    presentation: () => presentation,
    onPresentation: listener => { presentations.add(listener); return () => { presentations.delete(listener); }; },
    setActive: active => { void lease.tell('active', active).catch(report('The window was not told a task page is worked')); },
    release: () => { void lease.release().catch(report('A task page was not given back to the window')); },
  };
}

const lentPages = windowResources<TaskPage, LeaseEvent>('The task page lease ended', async ({ appId, sessionId, browserId }, { id, signal, say }) => {
  const { appSessionAppPages, desktopTaskPage } = await import('./session-app-page-host');
  const native = await desktopTaskPage(sessionId, browserId);
  // The App's own page asks for it by the id its program was given.
  const unhold = appSessionAppPages.hold({ id, extensionId: appId, sessionId, access: { signal }, native, closed: false });
  let offMessage: (() => void) | undefined;
  const offClose = native.protocol.onClose(reason => say({ type: 'closed', reason }));
  const offPresentation = native.onPresentation?.(value => say({ type: 'presentation', value }));
  return {
    value: { title: native.title, url: native.url, presentation: native.presentation?.() ?? null } satisfies Opened,
    methods: {
      listen() {
        offMessage ??= native.protocol.onMessage((method, params, frame) =>
          say({ type: 'message', method, params, ...(frame === undefined ? {} : { sessionId: frame }) }));
      },
      send: ({ maintain, method, params, frame }: Send, call: AbortSignal) => {
        const { protocol } = native;
        return (maintain ? protocol.maintain!.bind(protocol) : protocol.send.bind(protocol))(method, params, frame, call);
      },
      active: (active: boolean) => native.setActive(active),
      cleanup: () => native.cleanup?.(),
    },
    async close() {
      unhold(); offMessage?.(); offPresentation?.();
      try { await native.cleanup?.(); }
      finally {
        offClose();
        native.protocol.close('The task page lease ended');
        native.release();
      }
    },
  };
});

/** In the window: what its account's process asks of a page leased to one of its Apps. */
export const answerTaskPageLeaseRequest = (request: TaskPageLeaseRequest, account: string) => lentPages(request, account);
