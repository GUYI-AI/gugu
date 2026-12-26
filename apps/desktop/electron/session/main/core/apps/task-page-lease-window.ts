// @@@task-page-lease-window — accounts in their own processes: an App's program runs in the account's process, the tab it
// borrows is in the window, and so is its page. The window leases the page with the code a single process uses
// (session-app-page-host.ts) and draws it inside the App (`pages.mount` is the App page's call, answered there). The
// account's process holds a `SessionAppPageNative` that stands for it: commands go over the window's link, and what the
// page says comes back with the next answer — a command's own, or the `events` question that waits for it — so it arrives
// in the order the page said it.
import { randomUUID } from 'node:crypto';
import type { PageProtocol } from '../browser/page-protocol';
import type { SessionAppPagePresentation } from '@shared/extensions/session-app-page-protocol';
import type { SessionAppPageNative } from './app-session-app-pages';
import { absent } from './app-window-link';
import { lendTo } from '../lent-to-account';
import { log } from '@main/lib/logger';

export type TaskPageLeaseRequest =
  | { op: 'open'; id: string; appId: string; sessionId: string; browserId: string }
  | { op: 'events' | 'listen' | 'cleanup' | 'release'; id: string }
  | { op: 'send'; id: string; call: string; maintain: boolean; method: string; params?: Record<string, unknown>; frame?: string }
  | { op: 'stop'; id: string; call: string }
  | { op: 'active'; id: string; active: boolean };
type LeaseEvent =
  | { type: 'message'; method: string; params: Record<string, unknown>; sessionId?: string }
  | { type: 'presentation'; value: SessionAppPagePresentation | null }
  | { type: 'closed'; reason: string };
type Reply = { value: unknown; events: LeaseEvent[] };
type Opened = { title: string; url: string; presentation: SessionAppPagePresentation | null };
type LeaseWindow = (request: TaskPageLeaseRequest) => Promise<unknown>;

/** Set in an account's process of this computer only. */
let leaseWindow: LeaseWindow | null = null;
export function setTaskPageLeaseWindow(call: LeaseWindow | null): void { leaseWindow = call; }
export const taskPageLeaseWindow = (): LeaseWindow | null => leaseWindow;

/** In the account's process: the page of that tab, leased by the window. */
export async function borrowTaskPageInWindow(
  window: LeaseWindow, page: { appId: string; sessionId: string; browserId: string },
): Promise<Omit<SessionAppPageNative, 'projectId' | 'closePage' | 'mount'>> {
  const id = randomUUID();
  const messages = new Set<Parameters<PageProtocol['onMessage']>[0]>();
  const closures = new Set<(reason: string) => void>();
  const presentations = new Set<(value: SessionAppPagePresentation | null) => void>();
  const calls = new WeakMap<AbortSignal, string>();
  let closed: string | undefined, attached = false, listening = false;
  let presentation: SessionAppPagePresentation | null = null;
  const report = (what: string) => (error: unknown) => log.warn(what, { error: String(error) });
  const end = (reason: string) => {
    if (closed !== undefined) return;
    closed = reason;
    for (const listener of closures) listener(reason);
    closures.clear(); messages.clear(); presentations.clear();
  };
  const ask = async (request: TaskPageLeaseRequest): Promise<unknown> => {
    const { value, events } = await window(request) as Reply;
    for (const event of events) {
      if (event.type === 'closed') end(event.reason);
      else if (event.type === 'message') for (const listener of messages) listener(event.method, event.params, event.sessionId);
      else {
        presentation = event.value;
        for (const listener of presentations) listener(presentation);
      }
    }
    return value;
  };

  const opened = await ask({ op: 'open', id, ...page }) as Opened;
  presentation = opened.presentation;
  void (async () => {
    while (closed === undefined) await ask({ op: 'events', id });
  })().catch(error => {
    if (!absent(error)) log.warn('A task page in the window stopped answering', { error: String(error) });
    end(absent(error) ? 'The window that held the page is gone' : String(error));
  });

  const send = (maintain: boolean): PageProtocol['send'] => async (method, params, frame, signal) => {
    signal?.throwIfAborted();
    if (closed !== undefined) throw new Error(closed);
    // One id per call, not per command: the window shows the call working in the page until it is told the call ended.
    let call = signal && calls.get(signal);
    if (!call) {
      call = randomUUID();
      if (signal) {
        const ended = call;
        calls.set(signal, ended);
        signal.addEventListener('abort', () => {
          void window({ op: 'stop', id, call: ended }).catch(report('The window was not told a page call ended'));
        }, { once: true });
      }
    }
    attached = true;
    return ask({ op: 'send', id, call, maintain, method, params, frame });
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
          void ask({ op: 'listen', id }).catch(report('The window did not start reporting what a task page says'));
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
    id, title: opened.title, url: opened.url, protocol,
    cleanup: async () => { await ask({ op: 'cleanup', id }); },
    presentation: () => presentation,
    onPresentation: listener => { presentations.add(listener); return () => { presentations.delete(listener); }; },
    setActive: active => { void ask({ op: 'active', id, active }).catch(report('The window was not told a task page is worked')); },
    release: () => { void window({ op: 'release', id }).catch(report('A task page was not given back to the window')); },
  };
}

/** What waits for the account's process until it next asks. */
function outbox() {
  const waiting: LeaseEvent[] = [];
  let wake: (() => void) | undefined, ended = false;
  return {
    put(event: LeaseEvent) { waiting.push(event); wake?.(); },
    end() { ended = true; wake?.(); },
    take: (): LeaseEvent[] => waiting.splice(0),
    async some(): Promise<void> {
      if (!waiting.length && !ended) await new Promise<void>(resolve => { wake = resolve; });
    },
  };
}

type Lent = {
  native: Omit<SessionAppPageNative, 'projectId' | 'closePage'>;
  out: ReturnType<typeof outbox>;
  calls: Map<string, AbortController>;
  listen(): void;
  giveBack(): Promise<void>;
};
/** What this window holds for its account's process. */
const lent = new Map<string, Lent>();

async function lendPage(request: Extract<TaskPageLeaseRequest, { op: 'open' }>, account: string): Promise<Reply> {
  const { appSessionAppPages, desktopTaskPage } = await import('./session-app-page-host');
  const { id, appId, sessionId, browserId } = request;
  const native = await desktopTaskPage(sessionId, browserId);
  const out = outbox(), calls = new Map<string, AbortController>(), lifetime = new AbortController();
  // The App's own page asks for it by the id its program was given.
  const unhold = appSessionAppPages.hold({ id, extensionId: appId, sessionId, access: { signal: lifetime.signal }, native, closed: false });
  let offMessage = () => {};
  const offClose = native.protocol.onClose(reason => out.put({ type: 'closed', reason }));
  const offPresentation = native.onPresentation?.(value => out.put({ type: 'presentation', value })) ?? (() => {});
  let listening = false;
  const giveBack = lendTo(account, async () => {
    lent.delete(id);
    lifetime.abort(new Error('The task page lease ended'));
    for (const controller of calls.values()) controller.abort(new Error('The task page lease ended'));
    unhold(); offMessage(); offPresentation();
    try { await native.cleanup?.(); }
    finally {
      offClose();
      native.protocol.close('The task page lease ended');
      native.release();
      out.put({ type: 'closed', reason: 'The task page lease ended' });
      out.end();
    }
  });
  lent.set(id, {
    native, out, calls, giveBack,
    listen() {
      if (listening) return;
      listening = true;
      offMessage = native.protocol.onMessage((method, params, frame) =>
        out.put({ type: 'message', method, params, ...(frame === undefined ? {} : { sessionId: frame }) }));
    },
  });
  const value: Opened = { title: native.title, url: native.url, presentation: native.presentation?.() ?? null };
  return { value, events: out.take() };
}

/** In the window: what its account's process asks of a page leased to one of its Apps. */
export async function answerTaskPageLeaseRequest(request: TaskPageLeaseRequest, account: string): Promise<Reply> {
  if (request.op === 'open') return lendPage(request, account);
  const one = lent.get(request.id);
  // Already given back: the one waiting for what it says is told it ended.
  if (!one) {
    if (request.op === 'send') throw new Error('The task page lease ended');
    return { value: null, events: [{ type: 'closed', reason: 'The task page lease ended' }] };
  }
  let value: unknown = null;
  switch (request.op) {
    case 'events': await one.out.some(); break;
    case 'listen': one.listen(); break;
    case 'send': {
      let call = one.calls.get(request.call);
      if (!call) one.calls.set(request.call, call = new AbortController());
      const { protocol } = one.native;
      value = await (request.maintain ? protocol.maintain!.bind(protocol) : protocol.send.bind(protocol))(
        request.method, request.params, request.frame, call.signal);
      break;
    }
    case 'stop': one.calls.get(request.call)?.abort(new Error('The call was stopped')); one.calls.delete(request.call); break;
    case 'active': one.native.setActive(request.active); break;
    case 'cleanup': await one.native.cleanup?.(); break;
    case 'release': await one.giveBack(); break;
  }
  return { value, events: one.out.take() };
}
