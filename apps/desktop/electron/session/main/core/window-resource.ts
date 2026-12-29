// @@@window-resource — accounts in their own processes: something of this computer's window that the account's process
// works (a tab's page, a page lent to an App, a live picture, an App's small window). Both ends of the exchange are here,
// over the window's link (server/window-calls.ts): the process opens it under an id, calls it, hears what it says and
// gives it back. What it says travels with the next answer, a call's own or the `events` question that waits for it, so
// it arrives in the order it was said. In the window it is lent to the account (lent-to-account.ts): given back by the
// process, on a lost link or when another account is shown, and the process is then told it ended.
import { randomUUID } from 'node:crypto';
import { log } from '@main/lib/logger';
import { lendTo } from './lent-to-account';

export type ResourceRequest<What> =
  | { op: 'open'; id: string; what: What }
  | { op: 'call'; id: string; method: string; args?: unknown; call?: string }
  | { op: 'stop'; id: string; call: string }
  | { op: 'events' | 'release'; id: string };
type Reply = { value: unknown; events: unknown[]; ended: boolean };

/** The code of a call on what the window no longer holds; the link carries an error's code across. */
export const RESOURCE_GONE = 'window_resource_gone';

/** In the account's process: what `what` names, opened in `window`. */
export async function openInWindow<What, Event = never>(
  window: (request: ResourceRequest<What>) => Promise<unknown>, what: What,
  { id = randomUUID(), hear }: { id?: string; hear?(event: Event): void } = {},
) {
  const ask = async (request: ResourceRequest<What>): Promise<Reply> => {
    const reply = await window(request) as Reply;
    for (const event of reply.events as Event[]) hear?.(event);
    return reply;
  };
  const calls = new WeakMap<AbortSignal, string>();
  /** One id per signal, not per call: the window shows the signal's call at work until told it ended. */
  const idOf = (signal: AbortSignal): string => {
    let call = calls.get(signal);
    if (!call) {
      const made = call = randomUUID();
      calls.set(signal, made);
      signal.addEventListener('abort', () => {
        void window({ op: 'stop', id, call: made }).catch(error => log.warn('The window was not told a call ended', { error: String(error) }));
      }, { once: true });
    }
    return call;
  };
  const call = async (method: string, args?: unknown, signal?: AbortSignal): Promise<unknown> =>
    (await ask({ op: 'call', id, method, args, ...(signal ? { call: idOf(signal) } : {}) })).value;
  return {
    id,
    value: (await ask({ op: 'open', id, what })).value,
    call,
    /** A call with nothing left to do once the window holds it no longer. */
    async tell(method: string, args?: unknown): Promise<void> {
      try { await call(method, args); }
      catch (error) { if ((error as { code?: unknown }).code !== RESOURCE_GONE) throw error; }
    },
    /** Hears it until the window holds it no longer; fails when the window is gone. Asked once. */
    async ended(): Promise<void> {
      while (!(await ask({ op: 'events', id })).ended);
    },
    async release(): Promise<void> { await window({ op: 'release', id }); },
  };
}

export type Lending<Event> = { id: string; signal: AbortSignal; say(event: Event): void; release(): Promise<void> };
export type Resource = {
  /** What opening it answers. */
  value?: unknown;
  methods: Record<string, (args: never, signal: AbortSignal) => unknown>;
  close(): void | Promise<void>;
};

/** In the window: answers for one kind of resource. `gone` is what a call on one given back says. */
export function windowResources<What, Event = never>(
  gone: string, open: (what: What, lending: Lending<Event>) => Resource | Promise<Resource>,
) {
  type Held = {
    resource: Promise<Resource>; lifetime: AbortSignal; calls: Map<string, AbortController>; release(): Promise<void>;
    waiting: Event[]; ended: boolean; wake?: () => void;
  };
  const held = new Map<string, Held>();

  return async (request: ResourceRequest<What>, account: string): Promise<Reply> => {
    const one = held.get(request.id);
    let value: unknown;
    if (request.op === 'open') {
      await one?.release();
      const { id, what } = request, lifetime = new AbortController();
      const release = lendTo(account, async () => {
        held.delete(id);
        lifetime.abort(new Error(gone));
        for (const call of opened.calls.values()) call.abort(lifetime.signal.reason);
        try { await (await opened.resource.catch(() => undefined))?.close(); }
        finally { opened.ended = true; opened.wake?.(); }
      });
      const say = (event: Event) => { opened.waiting.push(event); opened.wake?.(); };
      const opened: Held = {
        resource: Promise.resolve().then(() => open(what, { id, signal: lifetime.signal, say, release })),
        lifetime: lifetime.signal, calls: new Map(), release, waiting: [], ended: false,
      };
      held.set(id, opened);
      try { return { value: (await opened.resource).value ?? null, events: [], ended: false }; }
      catch (error) { await release(); throw error; }
    }
    if (!one) {
      if (request.op === 'call') throw Object.assign(new Error(gone), { code: RESOURCE_GONE });
      return { value: null, events: [], ended: true };
    }
    switch (request.op) {
      case 'events':
        if (!one.waiting.length && !one.ended) await new Promise<void>(resolve => { one.wake = resolve; });
        break;
      case 'call': {
        const { methods } = await one.resource;
        let signal = one.lifetime;
        if (request.call) {
          let call = one.calls.get(request.call);
          if (!call) one.calls.set(request.call, call = new AbortController());
          signal = call.signal;
        }
        value = await methods[request.method]!(request.args as never, signal);
        break;
      }
      case 'stop': one.calls.get(request.call)?.abort(new Error('The call was stopped')); one.calls.delete(request.call); break;
      case 'release': await one.release(); break;
    }
    return { value: value ?? null, events: one.waiting.splice(0), ended: one.ended };
  };
}
