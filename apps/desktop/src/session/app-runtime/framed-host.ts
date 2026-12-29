import { APP_FRAME_MARKER, type FrameToHost, type HostToFrame } from '@shared/extensions/app-runtime-protocol';
import { EXTENSION_API_VERSION } from '@shared/extensions/bridge-protocol';
import { hostEventHub, hostMembers } from '@shared/extensions/host-calls';
import type { GuguHost } from './host';

/**
 * The host of an App running in an iframe of the outer gugu page — the phone (真源 §2.2). The
 * same shape the desktop preload exposes as `__guguHost`, over postMessage to `window.parent`.
 *
 * Only what the phone has is here (`BRIDGE_VERBS` rows whose `hosts` has `phone`): a verb that is missing is missing,
 * and an App feature-detects it (`typeof gugu.x`), exactly as it would on a host without a capability. Everything
 * here is a request; the outer page decides every answer from its own binding of this frame,
 * and takes the person's gesture from the App's gate, this window's parent (gate.ts) — never from this page.
 */
export function framedHost(): GuguHost & Record<string, unknown> {
  const parent = window.parent;
  // This document's start, ahead of its first call: the outer page lets go of what the frame's previous document held.
  parent.postMessage({ m: APP_FRAME_MARKER, t: 'hello' } satisfies FrameToHost, '*');
  if (PerformanceObserver.supportedEntryTypes.includes('paint')) {
    const firstPaint = new PerformanceObserver((list) => {
      if (!list.getEntries().some((entry) => entry.name === 'first-contentful-paint')) return;
      parent.postMessage({ m: APP_FRAME_MARKER, t: 'painted' } satisfies FrameToHost, '*');
      firstPaint.disconnect();
    });
    firstPaint.observe({ type: 'paint', buffered: true });
  } else window.addEventListener('load', () => parent.postMessage({ m: APP_FRAME_MARKER, t: 'painted' } satisfies FrameToHost, '*'));
  return messageHost(
    {
      post: (message) => parent.postMessage(message, '*'),
      listen: (handler) =>
        window.addEventListener('message', (event) => {
          if (event.source === parent) handler(event.data);
        }),
    },
    { framed: true },
  );
}

/**
 * The same host over any two-way message channel: an iframe's parent (the phone), or a program's IPC
 * channel to main (F16 — an App's MCP program gets the same `gugu`). One protocol, one implementation.
 */
export function messageHost(
  transport: { post(message: FrameToHost): void; listen(handler: (message: unknown) => void): void },
  flags: { framed?: true; program?: true; background?: true },
): GuguHost & Record<string, unknown> {
  let seq = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: unknown) => void }>();
  const events = hostEventHub();

  transport.listen((data) => {
    const message = data as HostToFrame | null;
    if (!message || message.m !== APP_FRAME_MARKER) return;
    if (message.t === 'result') {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      // Rejected with a plain `{ code, message, detail }`, as the preload does; `coded` makes it an Error.
      if (message.ok) waiting.resolve(message.value);
      else waiting.reject({ code: message.code, message: message.message, ...(message.detail ? { detail: message.detail } : {}) });
    } else if (message.t === 'event') {
      events.deliver(message.event);
    }
  });

  const call = (method: string, args: unknown = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      transport.post({ m: APP_FRAME_MARKER, t: 'call', id, method, args });
    });
  return {
    apiVersion: EXTENSION_API_VERSION,
    ...flags,
    ...hostMembers(flags.background ? 'background' : flags.program ? 'program' : 'phone', call, events.on),
  } as GuguHost & Record<string, unknown>;
}
