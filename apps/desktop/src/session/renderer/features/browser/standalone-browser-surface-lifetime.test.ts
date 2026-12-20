// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserPageCrashedChannel, browserPageEventChannel } from '@shared/events/browserEvents';
import { createStandaloneSurfaceState, mountStandaloneBrowserSurface } from './standalone-browser-surface-lifetime';

const mocks = vi.hoisted(() => ({
  mountPage: vi.fn(), watch: vi.fn(async () => {}), unwatch: vi.fn(async () => ({})),
  send: vi.fn(), control: vi.fn(async () => ({})), off: vi.fn(), mountProjection: vi.fn(),
  listeners: new Map<unknown, (payload: never) => void>(),
}));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { browser: { mountPage: mocks.mountPage, watchBrowserPage: mocks.watch, unwatchTaskPage: mocks.unwatch,
    sendTaskPage: mocks.send, controlTaskPage: mocks.control } },
  events: { on: (channel: unknown, listener: (payload: never) => void) => { mocks.listeners.set(channel, listener); return mocks.off; } },
}));
vi.mock('@/session/app-runtime/projection-view', () => ({ mountProjection: mocks.mountProjection }));
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
const mounted = { success: true, ready: true, state: { url: 'http://localhost', title: 'Fixture', canGoBack: false, canGoForward: false } };
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function start(size?: { width: number; height: number }) {
  const viewport = document.createElement('div'), picture = document.createElement('div');
  if (size) vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect(size));
  const onHandle = vi.fn(), changes = createStandaloneSurfaceState();
  return { changes, onHandle, lifetime: mountStandaloneBrowserSurface({ browserId: 'fixture', partition: 'persist:fixture',
    initialUrl: 'http://localhost', visible: true, viewport, picture, changes, onHandle }) };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => vi.useRealTimers());

describe('standalone page stream lifetime', () => {
  it('says the page crashed when its Chrome went away, keeping the address it was at to open again', async () => {
    mocks.mountPage.mockResolvedValue(mounted);
    const close = vi.fn(async () => {});
    mocks.mountProjection.mockResolvedValue({ close });
    const view = start();
    await flush();
    const page = mocks.listeners.get(browserPageEventChannel) as (event: unknown) => void;
    page({ browserId: 'fixture', type: 'did-navigate', detail: { url: 'http://localhost/deep' }, state: { url: 'http://localhost/deep', title: '', canGoBack: true, canGoForward: false } });
    const crash = mocks.listeners.get(browserPageCrashedChannel) as (event: unknown) => void;
    crash({ browserId: 'another-tab' });
    expect(view.changes.get().crashed).toBeUndefined();
    crash({ browserId: 'fixture' });
    expect(view.changes.get()).toMatchObject({ state: 'closed', crashed: { url: 'http://localhost/deep' } });
    expect(close).toHaveBeenCalled();
    expect(view.onHandle).toHaveBeenLastCalledWith(null);
  });

  it('stops waiting for a late mount and never promotes its stale reply', async () => {
    vi.useFakeTimers();
    const pending = deferred<typeof mounted>();
    mocks.mountPage.mockReturnValueOnce(pending.promise);
    const view = start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(view.changes.get()).toMatchObject({ state: 'closed', timedOut: true });
    pending.resolve(mounted);
    await flush();
    expect(view.onHandle.mock.calls).toEqual([[null]]);
    expect(mocks.mountProjection).not.toHaveBeenCalled();
    // Both of its listeners (page events, crash) are released.
    expect(mocks.off).toHaveBeenCalledTimes(2);
  });

  it('fails a stalled first frame without timing out a hidden tab or a live retry', async () => {
    vi.useFakeTimers();
    mocks.mountPage.mockResolvedValue(mounted);
    const close = vi.fn(async () => {});
    mocks.mountProjection.mockResolvedValue({ close });
    const view = start();
    await flush();
    view.lifetime.setVisible(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(view.changes.get().timedOut).toBe(false);
    view.lifetime.setVisible(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(view.changes.get().timedOut).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
    mocks.mountProjection.mock.calls[1][3].state('live');
    expect(view.changes.get().state).toBe('closed');
    const retry = start();
    await flush();
    mocks.mountProjection.mock.calls[2][3].state('live');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(retry.changes.get()).toMatchObject({ state: 'live', timedOut: false });
    retry.lifetime.close();
  });


  it('offers installation without opening a second kind of browser', async () => {
    vi.useFakeTimers();
    mocks.mountPage.mockResolvedValueOnce({ success: false, error: 'install-chrome' });
    const view = start();
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(view.changes.get()).toMatchObject({ install: true, timedOut: false });
    expect(mocks.mountProjection).not.toHaveBeenCalled();
    view.lifetime.close();
  });

  it('does not mount a picture or publish a handle after the surface has closed', async () => {
    const pending = deferred<typeof mounted>();
    mocks.mountPage.mockReturnValueOnce(pending.promise);
    const view = start();
    view.lifetime.close();
    pending.resolve(mounted);
    await flush();
    expect(mocks.mountProjection).not.toHaveBeenCalled();
    expect(view.onHandle.mock.calls).toEqual([[null]]);
    // Both of its listeners (page events, crash) are released.
    expect(mocks.off).toHaveBeenCalledTimes(2);
  });

  it('closes a late watch after hiding, and ignores its frames when a fresh watch is shown', async () => {
    mocks.mountPage.mockResolvedValueOnce(mounted);
    const pending = deferred<{ close(): Promise<void> }>();
    const oldClose = vi.fn(async () => {}), newClose = vi.fn(async () => {});
    mocks.mountProjection.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ close: newClose });
    const view = start();
    await flush();
    const first = mocks.mountProjection.mock.calls[0][3];
    view.lifetime.setVisible(false);
    view.lifetime.setVisible(true);
    await flush();
    const second = mocks.mountProjection.mock.calls[1][3];
    second.state('live');
    second.painted({ width: 800, height: 600, sequence: 2 });
    first.state('closed');
    first.painted({ width: 1, height: 1, sequence: 1 });
    pending.resolve({ close: oldClose });
    await flush();
    expect(oldClose).toHaveBeenCalledOnce();
    expect(view.changes.get()).toMatchObject({ state: 'live', frame: { width: 800, height: 600 } });
    view.lifetime.close();
    expect(newClose).toHaveBeenCalledOnce();
  });

  it('releases a pending connection on timeout before the host replies', async () => {
    vi.useFakeTimers();
    mocks.mountPage.mockResolvedValueOnce(mounted);
    const pending = deferred<void>();
    mocks.watch.mockReturnValueOnce(pending.promise);
    mocks.mountProjection.mockImplementationOnce(async host => {
      await host.projection.watch({ watchId: 'pending' });
      return { close: () => host.projection.unwatch({ watchId: 'pending' }) };
    });
    const view = start();
    await vi.advanceTimersByTimeAsync(30_000);
    const removed = mocks.unwatch.mock.calls.length;
    pending.resolve();
    await flush();
    expect(view.changes.get().timedOut).toBe(true);
    expect(removed).toBe(1);
    expect(mocks.unwatch).toHaveBeenCalledExactlyOnceWith('pending');
  });

  it('sends the pane size before the watch can start capturing', async () => {
    mocks.mountPage.mockResolvedValueOnce(mounted);
    mocks.mountProjection.mockResolvedValueOnce({ close: vi.fn(async () => {}) });
    const view = start({ width: 360.5, height: 795 });
    await flush();
    const host = mocks.mountProjection.mock.calls[0][0];
    await host.projection.watch({ watchId: 'first-watch' });
    expect(mocks.watch).toHaveBeenCalledWith({ browserId: 'fixture', watchId: 'first-watch',
      viewport: { width: 361, height: 795, scale: 1 } });
    view.lifetime.close();
  });

  it('exposes a mount failure without claiming that the page is ready', async () => {
    mocks.mountPage.mockResolvedValueOnce({ success: false, error: 'The engine could not start' });
    const view = start();
    await flush();
    expect(view.changes.get()).toMatchObject({ state: 'closed', error: new Error('The engine could not start') });
    expect(view.onHandle).not.toHaveBeenCalled();
    expect(mocks.mountProjection).not.toHaveBeenCalled();
    view.lifetime.close();
  });
});
