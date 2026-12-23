import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PageTarget, type PipeConnection } from './server-session-browser';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

const TARGET = 'T1';
const WATCH = 'S-watch';
const AGENT = 'S-agent';

/** A Chrome that answers the few commands a page needs to be watched, and records what it was asked. */
async function fixture(replies: Record<string, (params: Record<string, unknown>, sessionId?: string) => unknown> = {}) {
  const connection = Object.assign(new EventEmitter(), {
    sent: [] as { method: string; params: Record<string, unknown>; sessionId?: string; timeoutMs?: number }[],
    closed: null,
    send: vi.fn(async (method: string, params: Record<string, unknown> = {}, sessionId?: string, wait?: { timeoutMs?: number }) => {
      connection.sent.push({ method, params, sessionId, ...(wait?.timeoutMs === undefined ? {} : { timeoutMs: wait.timeoutMs }) });
      if (replies[method]) return replies[method]!(params, sessionId);
      if (method === 'Target.attachToTarget') return { sessionId: connection.sent.filter(call => call.method === method).length === 1 ? WATCH : AGENT };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
      if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
      return {};
    }),
  });
  const target = new PageTarget(connection as unknown as PipeConnection, TARGET);
  await target.watch();
  const event = (method: string, params: Record<string, unknown>, sessionId?: string) => connection.emit('event', { method, params, ...(sessionId ? { sessionId } : {}) });
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const sentMethods = (method: string) => connection.sent.filter(call => call.method === method);
  return { connection, target, event, settle, sentMethods };
}

describe('a server page: its title', () => {
  it('reads the title of a page whose first load ended before the main frame was known, when no stop event is left to read it', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'Loaded' } }) });
    await f.settle();
    expect(f.target.getTitle()).toBe('Loaded');
  });
});

describe('a server page: requests from its other processes (@@@request-targets)', () => {
  it('prepares a frame or service worker of another process before it runs, and answers its requests on its session', async () => {
    const f = await fixture();
    const prepared: string[] = [];
    await f.target.interceptRequestTargets(async command => { await command('Fetch.enable', { patterns: [] }); prepared.push('done'); }, new AbortController().signal);
    expect(f.sentMethods('Target.setAutoAttach')).toEqual([{ method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId: WATCH }]);

    f.event('Target.attachedToTarget', { sessionId: 'S-frame', targetInfo: { targetId: 'F1', type: 'iframe' }, waitingForDebugger: true }, WATCH);
    await f.settle();
    const onFrame = f.connection.sent.filter(call => call.sessionId === 'S-frame').map(call => call.method);
    expect(onFrame).toEqual(['Fetch.enable', 'Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
    expect(prepared).toEqual(['done']);

    const paused: unknown[] = [];
    f.target.on('request-paused', (request: unknown) => paused.push(request));
    f.event('Fetch.requestPaused', { requestId: 'r1', request: { url: 'http://localhost:3000/' } }, 'S-frame');
    expect(paused).toEqual([{ requestId: 'r1', request: { url: 'http://localhost:3000/' }, sessionId: 'S-frame' }]);
    await f.target.requestCommand('S-frame', 'Fetch.continueRequest', { requestId: 'r1' });
    expect(f.connection.sent.at(-1)).toEqual({ method: 'Fetch.continueRequest', params: { requestId: 'r1' }, sessionId: 'S-frame', timeoutMs: 10_000 });
    // Every command to a frame or worker has a deadline: none stays paused on a reply that does not come.
    expect(f.connection.sent.filter(call => call.sessionId === 'S-frame').every(call => call.timeoutMs === 10_000)).toBe(true);


    f.event('Target.detachedFromTarget', { sessionId: 'S-frame' }, WATCH);
    await expect(f.target.requestCommand('S-frame', 'Fetch.continueRequest', { requestId: 'r2' })).rejects.toThrow(/gone/);
  });

  it('lets a dedicated worker run without its own Fetch: its requests pause on its frame', async () => {
    const f = await fixture();
    const prepare = vi.fn(async () => {});
    await f.target.interceptRequestTargets(prepare, new AbortController().signal);
    f.event('Target.attachedToTarget', { sessionId: 'S-worker', targetInfo: { targetId: 'W2', type: 'worker' }, waitingForDebugger: true }, WATCH);
    await f.settle();
    expect(prepare).not.toHaveBeenCalled();
    expect(f.connection.sent.filter(call => call.sessionId === 'S-worker').map(call => call.method)).toEqual(['Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
  });

  it('still runs a frame whose preparation failed, and says so', async () => {
    const f = await fixture({ 'Fetch.enable': () => { throw new Error('no Fetch here'); } });
    const errors: unknown[] = [];
    f.target.on('request-target-error', (error: unknown) => errors.push(String(error)));
    await f.target.interceptRequestTargets(async command => { await command('Fetch.enable', {}); }, new AbortController().signal);
    f.event('Target.attachedToTarget', { sessionId: 'S-frame', targetInfo: { targetId: 'F1', type: 'iframe' }, waitingForDebugger: true }, WATCH);
    await f.settle();
    expect(f.connection.sent.filter(call => call.sessionId === 'S-frame').map(call => call.method)).toEqual(['Fetch.enable', 'Runtime.runIfWaitingForDebugger']);
    expect(errors).toEqual(['Error: no Fetch here']);
  });

  it('prepares a service worker that two tabs share once, and again through the other tab when the first lets go', async () => {
    const f = await fixture();
    const second = new PageTarget(f.connection as unknown as PipeConnection, 'T2');
    await second.watch();
    const enabled: string[] = [];
    const prepare = (page: string) => async (command: (method: string, params: Record<string, unknown>) => Promise<unknown>) => {
      await command('Fetch.enable', {}); enabled.push(page);
    };
    await f.target.interceptRequestTargets(prepare('first'), new AbortController().signal);
    await second.interceptRequestTargets(prepare('second'), new AbortController().signal);
    const worker = { targetId: 'SW1', type: 'service_worker' };
    f.event('Target.attachedToTarget', { sessionId: 'S-sw-1', targetInfo: worker, waitingForDebugger: true }, WATCH);
    f.event('Target.attachedToTarget', { sessionId: 'S-sw-2', targetInfo: worker, waitingForDebugger: true }, AGENT);
    await f.settle();
    expect(enabled).toEqual(['first']);
    // Both sessions are let run.
    expect(f.connection.sent.filter(call => call.method === 'Runtime.runIfWaitingForDebugger').map(call => call.sessionId).sort()).toEqual(['S-sw-1', 'S-sw-2']);

    f.event('Target.targetDestroyed', { targetId: TARGET });
    await f.settle();
    expect(enabled).toEqual(['first', 'second']);
    await expect(f.target.requestCommand('S-sw-1', 'Fetch.continueRequest', { requestId: 'r' })).rejects.toThrow(/gone/);
  });
});
