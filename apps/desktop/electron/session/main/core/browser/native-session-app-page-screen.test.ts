import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ pages: vi.fn(), acquire: vi.fn(), warn: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: mocks.warn } }));
vi.mock('./browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browsersOfSession: mocks.pages } }));
vi.mock('./browser-page-runtime', () => ({ acquireBrowserPage: mocks.acquire }));
import { nativeSessionAppPageForScreen } from './native-session-app-page-screen';
import { leavingAgain } from './page-leaving';

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('watches only an existing owned tab, preserves its layout, and releases only its own rendering lease', async () => {
  vi.useFakeTimers();
  const image = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), toJPEG: () => Buffer.from('page'), toPNG: () => Buffer.from('page') };
  const page = Object.assign(new EventEmitter(), {
    capturePage: vi.fn(async () => image), executeJavaScript: vi.fn(async () => ({ width: 800, height: 600 })),
    isDestroyed: () => false, getURL: () => 'https://example.org/', getTitle: () => 'Example', isLoading: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false }, getZoomFactor: () => 2, sendInputEvent: vi.fn(),
  });
  const lease = { ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn(), snapshot: vi.fn(async () => image) };
  mocks.pages.mockImplementation((session: string) => session === 'owned' ? [{ browserId: 'page', webContents: page }] : []);
  mocks.acquire.mockReturnValue(lease);
  expect(nativeSessionAppPageForScreen('other')).toBeNull();
  const screen = nativeSessionAppPageForScreen('owned')!;
  // Every viewer gets a new wrapper; the tab it shows is what they share.
  expect(nativeSessionAppPageForScreen('owned')!.surface).toBe(screen.surface);
  expect(screen.surface).toBe(page);
  const publish = vi.fn();
  await screen.startScreen(publish);
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ data: Buffer.from('page').toString('base64'), width: 800, height: 600,
    feedback: expect.objectContaining({ target: expect.objectContaining({ revision: 1 }) }) }));
  expect(lease.setActive).toHaveBeenCalledWith(true);
  await screen.control({ action: 'resize', width: 390, height: 700, scale: 2 });
  expect(page.executeJavaScript).toHaveBeenCalledTimes(1);
  await screen.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 150, button: 'left' });
  expect(page.sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'mouseDown', x: 200, y: 300 }));
  await screen.input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 150, deltaX: 0, deltaY: 200 });
  expect(page.sendInputEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'mouseWheel', deltaY: -200 }));
  await screen.stopScreen();
  await vi.advanceTimersByTimeAsync(1000);
  expect(lease.snapshot).toHaveBeenCalledTimes(1);
  expect(page.capturePage).not.toHaveBeenCalled();
  expect(lease.dispose).toHaveBeenCalledTimes(1);
  expect(page.listenerCount('did-navigate')).toBe(0);
});

it('stopped in the moment it starts, it leaves no capture loop, listener or lease behind', async () => {
  vi.useFakeTimers();
  const image = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), toJPEG: () => Buffer.from('page') };
  const page = Object.assign(new EventEmitter(), {
    executeJavaScript: vi.fn(async () => ({ width: 800, height: 600 })), isDestroyed: () => false, getTitle: () => 'Example',
  });
  const lease = { ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn(), snapshot: vi.fn(async () => image) };
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]); mocks.acquire.mockReturnValue(lease);
  const screen = nativeSessionAppPageForScreen('owned')!, publish = vi.fn();
  const starting = screen.startScreen(publish);
  await screen.stopScreen();
  await starting;
  await vi.advanceTimersByTimeAsync(1000);
  expect(publish).not.toHaveBeenCalled(); expect(lease.snapshot).not.toHaveBeenCalled();
  expect(lease.dispose).toHaveBeenCalled(); expect(page.listenerCount('did-navigate')).toBe(0);
});

it('recovers a live tab after its first native capture rejects and stops retrying when its viewer closes', async () => {
  vi.useFakeTimers();
  const image = { isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }), toJPEG: () => Buffer.from('real frame') };
  const page = Object.assign(new EventEmitter(), {
    executeJavaScript: vi.fn(async () => ({ width: 1280, height: 900 })), isDestroyed: () => false, getTitle: () => 'Example',
  });
  const lease = { ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn(),
    snapshot: vi.fn().mockRejectedValueOnce(new Error('UnknownVizError')).mockResolvedValue(image) };
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]); mocks.acquire.mockReturnValue(lease);
  const screen = nativeSessionAppPageForScreen('owned')!, publish = vi.fn(), destroyed = vi.fn();
  screen.once('destroyed', destroyed);
  await screen.startScreen(publish);
  expect(publish).not.toHaveBeenCalled(); expect(destroyed).not.toHaveBeenCalled();
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Could not watch the task browser tab', { error: 'Error: UnknownVizError' });
  await vi.advanceTimersByTimeAsync(250);
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ data: Buffer.from('real frame').toString('base64'), width: 1280, height: 900,
    feedback: expect.objectContaining({ target: expect.objectContaining({ revision: 1 }) }) }));
  await screen.stopScreen();
  await vi.advanceTimersByTimeAsync(1000);
  expect(lease.snapshot).toHaveBeenCalledTimes(2); expect(lease.dispose).toHaveBeenCalledTimes(1);
});

it('holds the next input until the page has the key, so text cannot overtake Enter', async () => {
  vi.useFakeTimers();
  const answers: (() => void)[] = [];
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, sendInputEvent: vi.fn(),
    mainFrame: { executeJavaScript: vi.fn(() => new Promise<void>(resolve => { answers.push(resolve); })) },
  });
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]);
  const screen = nativeSessionAppPageForScreen('owned')!;
  let taken = false;
  const enter = screen.input('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' }).then(() => { taken = true; });
  await vi.advanceTimersByTimeAsync(10);
  expect([page.sendInputEvent.mock.calls.length, taken]).toEqual([1, false]);
  answers[0]!();
  await enter;
  await screen.input('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter' });
  expect(page.mainFrame.executeJavaScript).toHaveBeenCalledTimes(1);
  // A page that does not answer holds it half a second, no longer.
  const stuck = screen.input('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' });
  await vi.advanceTimersByTimeAsync(500);
  await stuck;
});

it('its toolbar\'s steps can be done again, so a page that asks before being left gets its question asked', async () => {
  const reload = vi.fn(), goBack = vi.fn(), loadURL = vi.fn(async () => {});
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, reload, loadURL, navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack },
    // The page's own record of its last `beforeunload`: the app moved it, not the page.
    executeJavaScriptInIsolatedWorld: vi.fn(async () => 'app'),
  });
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]);
  const screen = nativeSessionAppPageForScreen('owned')!;
  for (const [control, done] of [[{ action: 'reload' }, reload], [{ action: 'back' }, goBack],
    [{ action: 'navigate', url: 'https://example.org/next' }, loadURL]] as const) {
    await screen.control(control);
    const again = await leavingAgain(page as never);
    await again?.();
    expect(done).toHaveBeenCalledTimes(2);
  }
});
