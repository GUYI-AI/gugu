import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ pages: vi.fn(), acquire: vi.fn(), warn: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: mocks.warn } }));
vi.mock('./browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browsersOfSession: mocks.pages } }));
vi.mock('./browser-page-runtime', () => ({ acquireBrowserPage: mocks.acquire }));
import { nativeSessionAppPageForScreen } from './native-session-app-page-screen';
import { leavingAgain } from './page-leaving';

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const fakeDebugger = (sendCommand: (method: string, params?: unknown) => Promise<unknown> = async () => ({})) => {
  let attached = false;
  return Object.assign(new EventEmitter(), { isAttached: () => attached, attach: () => { attached = true; },
    detach: () => { attached = false; }, sendCommand: vi.fn(sendCommand) });
};

it('watches only an existing owned tab, preserves its layout, and releases only its own rendering lease', async () => {
  vi.useFakeTimers();
  const image = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), toJPEG: () => Buffer.from('page'), toPNG: () => Buffer.from('page') };
  const page = Object.assign(new EventEmitter(), {
    capturePage: vi.fn(async () => image), executeJavaScript: vi.fn(async () => ({ width: 800, height: 600 })),
    isDestroyed: () => false, getURL: () => 'https://example.org/', getTitle: () => 'Example', isLoading: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false }, debugger: fakeDebugger(), getZoomFactor: () => 0.5,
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
  // In the page's own CSS pixels, whatever its zoom.
  await screen.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 150, button: 'left' });
  expect(page.debugger.sendCommand).toHaveBeenLastCalledWith('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 150, button: 'left' });
  // A wheel's turn is the window's: the page's 200 pixels are 100 of them on a tab shown at half size.
  await screen.input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 150, deltaX: 0, deltaY: 200 });
  expect(page.debugger.sendCommand).toHaveBeenLastCalledWith('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 150, deltaX: 0, deltaY: 100 });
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

it('sends each input as it arrives, waiting for no answer: a press that opened a dialog answers only after it', async () => {
  const answers: (() => void)[] = [];
  const debuggerApi = fakeDebugger(() => new Promise<void>(resolve => { answers.push(resolve); }));
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false, debugger: debuggerApi });
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]);
  const screen = nativeSessionAppPageForScreen('owned')!;
  let released = false;
  const release = screen.input('Input.dispatchMouseEvent', { type: 'mouseReleased' }).then(() => { released = true; });
  const move = screen.input('Input.dispatchMouseEvent', { type: 'mouseMoved' });
  await vi.waitFor(() => expect(debuggerApi.sendCommand.mock.calls.map(([, params]) => (params as { type: string }).type)).toEqual(['mouseReleased', 'mouseMoved']));
  expect(released).toBe(false);
  answers.forEach(answer => answer());
  await Promise.all([release, move]);
});

it('once the watch is over, what was still on its way reaches neither the page nor its debugger', async () => {
  const preparing: (() => void)[] = [];
  const debuggerApi = fakeDebugger(method => method === 'Page.enable' ? new Promise<void>(resolve => { preparing.push(resolve); }) : Promise.resolve({}));
  const reload = vi.fn();
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false, debugger: debuggerApi, mainFrame: { framesInSubtree: [] }, reload });
  mocks.pages.mockReturnValue([{ browserId: 'page', webContents: page }]);
  const screen = nativeSessionAppPageForScreen('owned')!;
  const hand = screen.prompts!(() => true);
  const typed = expect(screen.input('Input.insertText', { text: 'late' })).rejects.toThrow('no longer watched');
  const moved = expect(screen.input('Input.dispatchMouseEvent', { type: 'mouseMoved' })).rejects.toThrow('no longer watched');
  const reloaded = expect(screen.control({ action: 'reload' })).rejects.toThrow('no longer watched');
  await vi.waitFor(() => expect(preparing).toHaveLength(1));
  // The viewer leaves while the page is still being made ready for their typing.
  hand.end();
  preparing.forEach(prepared => prepared());
  await Promise.all([typed, moved, reloaded, expect(screen.input('Input.insertText', { text: 'later' })).rejects.toThrow('no longer watched')]);
  expect(debuggerApi.sendCommand.mock.calls.filter(([method]) => method.startsWith('Input.'))).toEqual([]);
  expect(debuggerApi.isAttached()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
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
