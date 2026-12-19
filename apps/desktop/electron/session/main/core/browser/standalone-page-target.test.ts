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
  const target = new PageTarget(connection as unknown as PipeConnection, TARGET, true);
  await target.watch();
  const event = (method: string, params: Record<string, unknown>, sessionId?: string) => connection.emit('event', { method, params, ...(sessionId ? { sessionId } : {}) });
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const sentMethods = (method: string) => connection.sent.filter(call => call.method === method);
  return { connection, target, event, settle, sentMethods };
}

describe('a standalone page: its title', () => {
  it('reads the title of a page whose first load ended before the main frame was known, when no stop event is left to read it', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'Loaded' } }) });
    await f.settle();
    expect(f.target.getTitle()).toBe('Loaded');
  });
});

describe('a standalone page: Chrome closes it', () => {
  it('tells when the page closes itself, as window.close() does, but not when Gugu closed it', async () => {
    const f = await fixture();
    const closed: unknown[] = [];
    f.target.on('closed-by-page', () => closed.push('closed'));
    f.target.expectClose();
    f.event('Target.targetDestroyed', { targetId: TARGET });
    expect(closed).toEqual([]);
    expect(f.target.isDestroyed()).toBe(true);
    const g = await fixture();
    const gClosed: unknown[] = [];
    g.target.on('closed-by-page', () => gClosed.push('closed'));
    g.event('Target.targetDestroyed', { targetId: 'another-page' });
    expect(gClosed).toEqual([]);
    g.event('Target.targetDestroyed', { targetId: TARGET });
    expect(gClosed).toEqual(['closed']);
    expect(g.target.isDestroyed()).toBe(true);
  });
});

describe('a standalone page: the icon in the tab', () => {
  const icons = (value: unknown) => ({ 'Runtime.evaluate': () => ({ result: { value } }) });

  it('reports the icons the loaded page declares, once for a document', async () => {
    const f = await fixture(icons(['http://site.test/fav.png', 'http://site.test/touch.png']));
    const updated: unknown[] = [];
    f.target.on('page-favicon-updated', (detail: unknown) => updated.push(detail));
    f.event('Page.frameStoppedLoading', { frameId: 'main' }, WATCH);
    await f.settle();
    f.event('Page.navigatedWithinDocument', { frameId: 'main', url: 'http://site.test/#x' }, WATCH);
    await f.settle();
    expect(updated).toEqual([{ favicons: ['http://site.test/fav.png', 'http://site.test/touch.png'] }]);
  });

  it('reports again for the next document and when the list changes within one', async () => {
    let value: string[] = ['http://site.test/a.png'];
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value } }) });
    const updated: unknown[] = [];
    f.target.on('page-favicon-updated', (detail: unknown) => updated.push(detail));
    f.event('Page.frameStoppedLoading', { frameId: 'main' }, WATCH); await f.settle();
    value = ['http://site.test/b.png'];
    f.event('Page.navigatedWithinDocument', { frameId: 'main', url: 'http://site.test/#y' }, WATCH); await f.settle();
    f.event('Page.frameNavigated', { frame: { id: 'main', url: 'http://other.test/' } }, WATCH);
    value = ['http://site.test/b.png'];
    f.event('Page.frameStoppedLoading', { frameId: 'main' }, WATCH); await f.settle();
    expect(updated).toEqual([{ favicons: ['http://site.test/a.png'] }, { favicons: ['http://site.test/b.png'] }, { favicons: ['http://site.test/b.png'] }]);
  });

  it('announces the icons on request even when it already reported them, for a tab that started listening after the page loaded', async () => {
    const f = await fixture(icons(['http://site.test/fav.png']));
    f.event('Page.frameStoppedLoading', { frameId: 'main' }, WATCH);
    await f.settle();
    const updated: unknown[] = [];
    f.target.on('page-favicon-updated', (detail: unknown) => updated.push(detail));
    await f.target.announceFavicons();
    expect(updated).toEqual([{ favicons: ['http://site.test/fav.png'] }]);
  });

  it('says nothing for a page without icons or one that cannot be read', async () => {
    for (const replies of [icons([]), icons(undefined), { 'Runtime.evaluate': () => { throw new Error('gone'); } }]) {
      const f = await fixture(replies);
      const updated: unknown[] = [];
      f.target.on('page-favicon-updated', (detail: unknown) => updated.push(detail));
      f.event('Page.frameStoppedLoading', { frameId: 'main' }, WATCH);
      await f.settle();
      expect(updated).toEqual([]);
    }
  });
});

describe('a standalone page: a main frame that fails to load', () => {
  const failure = (url: string, extra: Record<string, unknown> = {}) => ({ frame: { id: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: url, ...extra } });

  it('reports Electron\'s did-fail-load with the error Chrome names on its error page', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'net::ERR_CERT_AUTHORITY_INVALID' } }) });
    const failed: unknown[] = [];
    f.target.on('did-fail-load', (detail: unknown) => failed.push(detail));
    f.event('Page.frameNavigated', failure('https://bad.test/'), WATCH);
    await f.settle();
    expect(failed).toEqual([{ errorCode: -202, errorDescription: 'ERR_CERT_AUTHORITY_INVALID', validatedURL: 'https://bad.test/' }]);
    expect(f.target.state().url).toBe('https://bad.test/'); // The address bar keeps what the person asked for, not Chrome's error page.
  });

  it('still reports the failure when the error page cannot be read', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => { throw new Error('gone'); } });
    const failed: unknown[] = [];
    f.target.on('did-fail-load', (detail: unknown) => failed.push(detail));
    f.event('Page.frameNavigated', failure('http://down.test/'), WATCH);
    await f.settle();
    expect(failed).toEqual([{ errorCode: -2, errorDescription: 'ERR_FAILED', validatedURL: 'http://down.test/' }]);
  });

  it('ignores pages that loaded and frames inside the page', async () => {
    const f = await fixture();
    const failed: unknown[] = [];
    f.target.on('did-fail-load', (detail: unknown) => failed.push(detail));
    f.event('Page.frameNavigated', { frame: { id: 'main', url: 'http://ok.test/' } }, WATCH);
    f.event('Page.frameNavigated', { frame: { id: 'child', parentId: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: 'http://ads.test/' } }, WATCH);
    await f.settle();
    expect(failed).toEqual([]);
  });
});

describe('a standalone page: Chrome reloads its own error page', () => {
  const failure = (url: string) => ({ frame: { id: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: url } });
  const MAIN = 'main';
  /** What Chrome does about a second after it showed an error page: it reloads the page itself, and says nothing more about the failure. */
  const chromeReloads = (f: Awaited<ReturnType<typeof fixture>>) => {
    f.event('Page.frameStartedNavigating', { frameId: MAIN, url: 'http://down.test/', navigationType: 'reload' }, WATCH);
    f.event('Page.frameStartedLoading', { frameId: MAIN }, WATCH);
  };
  const watchLoading = (f: Awaited<ReturnType<typeof fixture>>) => {
    const loading: boolean[] = [];
    f.target.on('state', () => loading.push(f.target.state().isLoading));
    const stopped: number[] = [];
    f.target.on('did-stop-loading', () => stopped.push(stopped.length));
    return { loading, stopped };
  };
  const mainFrame = (f: Awaited<ReturnType<typeof fixture>>) => f.event('Page.frameNavigated', { frame: { id: MAIN, url: 'http://start.test/' } }, WATCH);

  it.each([
    ['a refused connection', 'ERR_CONNECTION_REFUSED', -102],
    ['a port Chrome will not use', 'ERR_UNSAFE_PORT', -9],
  ])('does not take Chrome\'s reload of the error page for %s as a new load, so the failure stays shown', async (_name, line, code) => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: line } }) });
    const failed: unknown[] = [];
    f.target.on('did-fail-load', (detail: unknown) => failed.push(detail));
    mainFrame(f);
    f.event('Page.frameNavigated', failure('http://down.test/'), WATCH);
    await f.settle();
    const seen = watchLoading(f);
    chromeReloads(f);
    expect(f.target.state().isLoading).toBe(false);
    f.event('Page.frameStoppedLoading', { frameId: MAIN }, WATCH);
    await f.settle();
    expect(seen.loading).not.toContain(true);
    expect(seen.stopped).toEqual([]);
    expect(f.target.state().url).toBe('http://down.test/');
    expect(failed).toEqual([{ errorCode: code, errorDescription: line, validatedURL: 'http://down.test/' }]);
  });

  it('still takes a reload Gugu asked for on the error page as a load', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'ERR_CONNECTION_REFUSED' } }) });
    f.event('Page.frameNavigated', failure('http://down.test/'), WATCH);
    await f.settle();
    await f.target.control({ action: 'reload' });
    chromeReloads(f);
    expect(f.target.state().isLoading).toBe(true);
    f.event('Page.frameStoppedLoading', { frameId: MAIN }, WATCH);
    expect(f.target.state().isLoading).toBe(false);
  });

  it('takes a reload the agent asked for through its own session as a load too', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'ERR_CONNECTION_REFUSED' } }) });
    f.target.debugger.attach();
    f.event('Page.frameNavigated', failure('http://down.test/'), WATCH);
    await f.settle();
    await f.target.debugger.sendCommand('Page.reload', {});
    chromeReloads(f);
    expect(f.target.state().isLoading).toBe(true);
  });

  it('takes a reload of a page that did not fail as a load', async () => {
    const f = await fixture();
    mainFrame(f);
    f.event('Page.frameStartedNavigating', { frameId: MAIN, url: 'http://start.test/', navigationType: 'reload' }, WATCH);
    f.event('Page.frameStartedLoading', { frameId: MAIN }, WATCH);
    expect(f.target.state().isLoading).toBe(true);
  });

  it('takes the next address as a load, and a reload Chrome makes that ends on a working page as the page loaded', async () => {
    const f = await fixture({ 'Runtime.evaluate': () => ({ result: { value: 'ERR_CONNECTION_REFUSED' } }) });
    f.event('Page.frameNavigated', failure('http://down.test/'), WATCH);
    await f.settle();
    chromeReloads(f);
    f.event('Page.frameNavigated', { frame: { id: MAIN, url: 'http://down.test/' } }, WATCH); // The server came back.
    const seen = watchLoading(f);
    f.event('Page.frameStoppedLoading', { frameId: MAIN }, WATCH);
    expect(seen.stopped).toEqual([0]);
    f.event('Page.frameStartedNavigating', { frameId: MAIN, url: 'http://other.test/', navigationType: 'differentDocument' }, WATCH);
    f.event('Page.frameStartedLoading', { frameId: MAIN }, WATCH);
    expect(f.target.state().isLoading).toBe(true);
  });
});

describe('a standalone page: it has the size of its pane', () => {
  it('is sized once Gugu has resized it, and not before', async () => {
    const f = await fixture();
    let sized = false;
    void f.target.sized().then(() => { sized = true; });
    await f.settle();
    expect(sized).toBe(false);
    await f.target.control({ action: 'resize', width: 370, height: 700, scale: 1 });
    await f.settle();
    expect(sized).toBe(true);
    expect(f.sentMethods('Emulation.setDeviceMetricsOverride')[0]?.params).toMatchObject({ width: 370, height: 700 });
  });

  it('applies a pane resize after Chrome has restored its layout following a screen capture', async () => {
    let captureStarted!: () => void;
    const started = new Promise<void>(resolve => { captureStarted = resolve; });
    let finishCapture!: () => void;
    const captured = new Promise<void>(resolve => { finishCapture = resolve; });
    let width = 756;
    const f = await fixture({
      'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', loaderId: 'document' } } }),
      'Page.getLayoutMetrics': () => ({ cssVisualViewport: { clientWidth: width, clientHeight: 413, pageX: 0, pageY: 0, scale: 1 } }),
      'Page.captureScreenshot': async () => {
        const oldWidth = width;
        captureStarted();
        await captured;
        width = oldWidth; // Chromium restores the emulation parameters saved at capture start.
        return { data: 'frame' };
      },
      'Emulation.setDeviceMetricsOverride': params => { width = Number(params.width); },
    });
    const screening = f.target.startScreen(() => {});
    await started;
    const resize = f.target.control({ action: 'resize', width: 361, height: 795, scale: 1 });
    try {
      await f.settle();
      expect(f.sentMethods('Emulation.setDeviceMetricsOverride')).toHaveLength(0);
    } finally {
      finishCapture();
      await Promise.all([screening, resize]);
      await f.target.stopScreen();
    }
    expect(width).toBe(361);
  });

  it('gives up waiting when the page closes before it was sized', async () => {
    const f = await fixture();
    const waiting = f.target.sized();
    f.target.destroy();
    await expect(waiting).rejects.toThrow('closed');
    await expect(f.target.sized()).rejects.toThrow('closed');
  });
});

it('answers an intercepted navigation before Chrome confirms the first viewport', async () => {
  const layout = Promise.withResolvers<void>();
  const f = await fixture({ 'Emulation.setDeviceMetricsOverride': () => layout.promise });
  const pending = f.target.control({ action: 'resize', width: 810, height: 600, scale: 1 });
  await Promise.resolve();
  expect(f.sentMethods('Emulation.setDeviceMetricsOverride')).toHaveLength(1);
  const continued = f.target.hostCommand('Fetch.continueRequest', { requestId: 'navigation' });
  await Promise.resolve();
  const sent = f.sentMethods('Fetch.continueRequest');
  layout.resolve();
  await Promise.all([pending, continued]);
  expect(sent).toHaveLength(1);
});

describe('a standalone page: requests from its other processes (@@@request-targets)', () => {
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
    const second = new PageTarget(f.connection as unknown as PipeConnection, 'T2', true);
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

    f.target.expectClose();
    f.event('Target.targetDestroyed', { targetId: TARGET });
    await f.settle();
    expect(enabled).toEqual(['first', 'second']);
    await expect(f.target.requestCommand('S-sw-1', 'Fetch.continueRequest', { requestId: 'r' })).rejects.toThrow(/gone/);
  });
});
