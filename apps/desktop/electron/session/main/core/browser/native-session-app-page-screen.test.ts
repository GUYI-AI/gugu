import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ pages: vi.fn(), acquire: vi.fn(), warn: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: mocks.warn } }));
vi.mock('./browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browsersOfSession: mocks.pages } }));
vi.mock('./browser-page-runtime', () => ({ acquireBrowserPage: mocks.acquire }));
import { nativeSessionAppPageForScreen } from './native-session-app-page-screen';
import { leavingAgain } from './page-leaving';
import { setAgentBrowserState } from './agent-browser-state';
import { holdTaskPage } from './held-task-page';
import { connectSessionAppPageScreen } from './session-app-page-screen';

afterEach(() => { vi.clearAllMocks(); });

const fakeDebugger = (sendCommand: (method: string, params?: unknown) => Promise<unknown> = async () => ({})) => {
  let attached = false;
  const api = Object.assign(new EventEmitter(), { isAttached: () => attached, attach: () => { attached = true; },
    detach: () => { attached = false; api.emit('detach'); }, sendCommand: vi.fn(sendCommand) });
  return api;
};
const sent = (api: ReturnType<typeof fakeDebugger>, method: string) => api.sendCommand.mock.calls.filter(([name]) => name === method);
const painted = (api: ReturnType<typeof fakeDebugger>, data: string) => api.emit('message', {}, 'Page.screencastFrame',
  { data, sessionId: 1, metadata: { deviceWidth: 400, deviceHeight: 300, pageScaleFactor: 1 } });
const turn = () => new Promise(resolve => setImmediate(resolve));
const fakeContents = (title = 'Example', zoom = 1) => Object.assign(new EventEmitter(), { isDestroyed: () => false,
  getURL: () => 'https://example.org/', getTitle: () => title, isLoading: () => false,
  navigationHistory: { canGoBack: () => false, canGoForward: () => false }, debugger: fakeDebugger(),
  getZoomFactor: () => zoom, executeJavaScript: vi.fn(async () => ({})) });
function watched(zoom = 1) {
  const page = fakeContents('Example', zoom);
  const lease = { ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn() };
  mocks.pages.mockImplementation((session: string) => session === 'owned' ? [{ browserId: 'page', webContents: page }] : []);
  mocks.acquire.mockReturnValue(lease);
  return { page, lease, screen: nativeSessionAppPageForScreen('owned')! };
}

it('watches only an existing owned tab by its screencast, preserves its layout, and releases only its own rendering lease', async () => {
  // Shown at half size, the view's 400 pixels are 800 of the page's.
  const { page, lease, screen } = watched(0.5);
  expect(nativeSessionAppPageForScreen('other')).toBeNull();
  // Every viewer gets a new wrapper; the tab it shows is what they share.
  expect(nativeSessionAppPageForScreen('owned')!.surface).toBe(screen.surface);
  expect(screen.surface).toBe(page);
  const publish = vi.fn();
  await screen.startScreen(publish);
  expect(lease.setActive).toHaveBeenCalledWith(true);
  expect(sent(page.debugger, 'Page.startScreencast')).toHaveLength(1);
  painted(page.debugger, 'cGFnZQ==');
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ data: 'cGFnZQ==', width: 800, height: 600,
    feedback: expect.objectContaining({ target: expect.objectContaining({ revision: 1 }) }) }));
  expect(sent(page.debugger, 'Page.screencastFrameAck')).toHaveLength(1);
  await screen.control({ action: 'resize', width: 390, height: 700, scale: 2 });
  expect(page.executeJavaScript).not.toHaveBeenCalled();
  // In the page's own CSS pixels, whatever its zoom.
  await screen.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 150, button: 'left' });
  expect(page.debugger.sendCommand).toHaveBeenLastCalledWith('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 150, button: 'left' });
  // A wheel's turn is the window's: the page's 200 pixels are 100 of them on a tab shown at half size.
  await screen.input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 150, deltaX: 0, deltaY: 200 });
  expect(page.debugger.sendCommand).toHaveBeenLastCalledWith('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 100, y: 150, deltaX: 0, deltaY: 100 });
  await screen.stopScreen();
  expect(sent(page.debugger, 'Page.stopScreencast')).toHaveLength(1);
  expect(lease.dispose).toHaveBeenCalledTimes(1);
  expect(page.listenerCount('did-navigate')).toBe(0);
  expect(page.debugger.listenerCount('message')).toBe(0);
});

it('picks the page a command runs on, then the one `js` worked, then a lent one, then the one already watched', () => {
  const tabs = ['first', 'second', 'third'].map(browserId => ({ browserId, webContents: { browserId } }));
  mocks.pages.mockReturnValue(tabs);
  const picked = (shown?: object) => (nativeSessionAppPageForScreen('owned', shown)!.surface as { browserId: string }).browserId;
  const [first, second] = tabs.map(tab => tab.webContents);
  expect(picked()).toBe('first');
  expect(picked(second)).toBe('second');
  setAgentBrowserState('third', 'lent');
  expect(picked(second)).toBe('third');
  setAgentBrowserState('first', 'lent');
  expect(picked(first)).toBe('first');
  const task = new AbortController();
  holdTaskPage('owned', task.signal, 'third');
  expect(picked(first)).toBe('third');
  // An App's command on another tab, while `js` still holds its own.
  setAgentBrowserState('second', 'driving');
  expect(picked(first)).toBe('second');
  task.abort();
  for (const { browserId } of tabs) setAgentBrowserState(browserId, 'idle');
});

it('keeps the picture coming when a driver takes the debugger over and when it lets go', async () => {
  const { page, screen } = watched();
  const publish = vi.fn();
  await screen.startScreen(publish);
  // The driver: the borrowed attachment ends and its own begins in the same moment.
  page.debugger.detach();
  page.debugger.attach();
  await turn();
  expect(sent(page.debugger, 'Page.startScreencast')).toHaveLength(2);
  page.debugger.detach();
  await turn();
  expect(sent(page.debugger, 'Page.startScreencast')).toHaveLength(3);
  expect(page.debugger.isAttached()).toBe(true);
  painted(page.debugger, 'bmV3');
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ data: 'bmV3' }));
  await screen.stopScreen();
  page.debugger.detach();
  await turn();
  expect(sent(page.debugger, 'Page.startScreencast')).toHaveLength(3);
  expect(page.debugger.isAttached()).toBe(false);
});

it('stopped as a driver\'s attachment ends, it does not start the screencast again', async () => {
  const { page, screen } = watched();
  await screen.startScreen(vi.fn());
  page.debugger.detach();
  // What the viewers held is let go and the screen stops before the queued restart runs.
  await screen.stopScreen();
  await turn();
  expect(sent(page.debugger, 'Page.startScreencast')).toHaveLength(1);
});

it('stopped in the moment it starts, it leaves no screencast, listener or lease behind', async () => {
  const { page, lease, screen } = watched();
  const publish = vi.fn();
  const starting = screen.startScreen(publish);
  await screen.stopScreen();
  await starting;
  expect(sent(page.debugger, 'Page.startScreencast')).toEqual([]);
  expect(page.debugger.isAttached()).toBe(false);
  expect(lease.dispose).toHaveBeenCalled(); expect(page.listenerCount('did-navigate')).toBe(0);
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

it('keeps to the tab already watched when its agent works none, over the one looked at since', () => {
  const tab = () => ({ isDestroyed: () => false });
  const newest = tab(), watching = tab();
  mocks.pages.mockReturnValue([{ browserId: 'newest', webContents: newest }, { browserId: 'watching', webContents: watching }]);
  expect(nativeSessionAppPageForScreen('owned', watching)!.surface).toBe(watching);
  expect(nativeSessionAppPageForScreen('owned')!.surface).toBe(newest);
});

it('watches the App tab `js` holds as it does a web tab, named by its tab and staying on its App', async () => {
  const { page, lease } = watched();
  mocks.pages.mockReturnValue([]);
  expect(nativeSessionAppPageForScreen('apps')).toBeNull();
  const task = new AbortController();
  holdTaskPage('apps', task.signal, undefined, { page: page as never, title: 'Notes' });
  const screen = nativeSessionAppPageForScreen('apps')!;
  expect(screen.surface).toBe(page);
  expect(screen.state()).toEqual({ url: '', title: 'Notes', isLoading: false, canGoBack: false, canGoForward: false });
  await screen.startScreen(vi.fn());
  // It keeps painting behind other tabs, on the same lease as a web tab.
  expect(lease.setActive).toHaveBeenLastCalledWith(true);
  await expect(screen.control({ action: 'navigate', url: 'https://example.org/' })).rejects.toThrow('stays on its App');
  await screen.stopScreen();
  expect(lease.dispose).toHaveBeenCalled();
  task.abort();
  expect(nativeSessionAppPageForScreen('apps')).toBeNull();
});

it('one watch goes web page, App tab and back among its own session\'s pages, never to another session\'s', async () => {
  const web = fakeContents('Web'), app = fakeContents(), otherWeb = fakeContents('Other web'), otherApp = fakeContents();
  mocks.pages.mockImplementation((session: string) => session === 'mine' ? [{ browserId: 'mine-web', webContents: web }]
    : [{ browserId: 'other-web', webContents: otherWeb }]);
  mocks.acquire.mockImplementation(() => ({ ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn() }));
  const titles: string[] = [];
  const viewer = await connectSessionAppPageScreen('mine', async shown => nativeSessionAppPageForScreen('mine', shown),
    () => {}, state => titles.push(state.title));
  const other = new AbortController(), mine = new AbortController();
  // The other session takes up its App tab: nothing of this watch moves.
  holdTaskPage('theirs', other.signal, undefined, { page: otherApp as never, title: 'Other notes' });
  await turn();
  expect(titles).toEqual(['Web']);
  holdTaskPage('mine', mine.signal, undefined, { page: app as never, title: 'Notes' });
  await vi.waitFor(() => expect(titles).toEqual(['Web', 'Notes']));
  mine.abort();
  await vi.waitFor(() => expect(titles).toEqual(['Web', 'Notes', 'Web']));
  for (const page of [otherWeb, otherApp]) expect(page.debugger.sendCommand).not.toHaveBeenCalled();
  await viewer.close();
  other.abort();
});
