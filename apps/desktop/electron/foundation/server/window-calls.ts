/**
 * @@@window-calls — design §16.3: an account process (accounts in their own processes) asks the window of this computer
 * what only the screen in front of the person answers, over the window's own link (its hello says `window`, see
 * attach-protocol.ts). The account process sends `{ type: 'window.call', request_id, method, params }`; the window
 * answers `{ type: 'window.reply', request_id, result }` or `{ …, error }` (server/ssh-link-ipc.ts). Either one may be any
 * size (@@@window-pieces).
 *
 * No window link open: the call fails at once with `window_absent`, never queued. The link closing fails what it had not
 * answered the same way. A newer window link takes the place of an older one (the window reconnected).
 */
import { randomUUID } from 'node:crypto';
import { screenOf } from '../../../shared/device-kind';
import { WINDOW_ACCOUNT_NOT_SHOWN, WINDOW_CALL, windowPieceJoiner, windowPieces } from './attach-protocol';
import type { WindowAnswers, WindowCapabilities, WindowCapability } from '../../server/window-capabilities';

type Pending = { resolve(value: unknown): void; reject(error: Error): void };
type WindowLink = { send(payload: unknown): void; pending: Map<string, Pending> };

let current: WindowLink | null = null;
// Not repeated by a later process of the same account: the window may still answer what the one before asked.
const PROCESS = randomUUID();
let nextId = 0;
const attached = new Set<() => void>();

/** Run after the hello handler has installed its publisher, including on a later reconnect. */
export function onWindowAttached(listener: () => void): () => void {
  attached.add(listener);
  const link = current;
  if (link) queueMicrotask(() => { if (current === link && attached.has(listener)) listener(); });
  return () => { attached.delete(listener); };
}

function windowError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function failAll(link: WindowLink, error: Error): void {
  for (const pending of link.pending.values()) pending.reject(error);
  link.pending.clear();
}

/** The window's link opened: `send` puts a payload on it. Returns what the link does with a reply, and its end. */
export function attachWindowLink(send: (payload: unknown) => void): { reply(payload: unknown): void; detach(): void } {
  const previous = current;
  const link: WindowLink = { send, pending: new Map() };
  current = link;
  const join = windowPieceJoiner();
  queueMicrotask(() => { if (current === link) for (const listener of attached) listener(); });
  if (previous) failAll(previous, windowError('window_absent', 'The window reconnected before it answered'));
  return {
    reply(payload) {
      const whole = join((payload ?? {}) as object);
      if (!whole) return;
      const { request_id: id, result, error } = whole as { request_id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };
      if (typeof id !== 'string') return;
      const pending = link.pending.get(id);
      if (!pending) return;
      link.pending.delete(id);
      if (error) pending.reject(windowError(typeof error.code === 'string' ? error.code : 'window_failed', typeof error.message === 'string' ? error.message : 'The window could not answer'));
      else pending.resolve(result);
    },
    detach() {
      if (current === link) current = null;
      failAll(link, windowError('window_absent', 'The window closed its link before it answered'));
    },
  };
}

type AskWindow<K extends WindowCapability> = (ask: WindowCapabilities[K]['ask']) => Promise<WindowCapabilities[K]['answer']>;

/** How an account's process of this computer asks the window for `name`; null where it does not ask: the window is here, or there is none. */
export function windowAsker<K extends WindowCapability>(name: K): AskWindow<K> | null {
  return screenOf() === 'window' ? ask => callWindow(name, ask) : null;
}

/** Ask the window of this computer; rejects with `window_absent` when it has no link open. */
export function callWindow<K extends WindowCapability>(method: K, params: WindowCapabilities[K]['ask']): Promise<WindowCapabilities[K]['answer']> {
  const link = current;
  if (!link) return Promise.reject(windowError('window_absent', 'No window of this computer is connected'));
  const id = `${PROCESS}-${++nextId}`;
  return new Promise((resolve, reject) => {
    link.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    for (const piece of windowPieces({ type: WINDOW_CALL, request_id: id, method, params })) link.send(piece);
  });
}

/** No window of this computer to ask, or one that shows another account. */
export function absent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'window_absent' || code === WINDOW_ACCOUNT_NOT_SHOWN;
}

/** In the window: what `answers` says to one question that came over the link. */
export function answerWith(answers: Partial<WindowAnswers>, method: string, ask: unknown, account: string): unknown {
  const one = Object.hasOwn(answers, method) ? answers[method as WindowCapability] : undefined;
  if (!one) throw windowError('unknown_method', `This window answers no ${method}`);
  return (one.answer as (ask: unknown, account: string) => unknown)(ask, account);
}

/** In the window: the link to that account's process is lost. */
export function endFor(answers: Partial<WindowAnswers>, account: string): void {
  for (const one of Object.values(answers)) one.gone?.(account);
}
