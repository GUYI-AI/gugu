import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asWindow, windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import type { AppSurfaceEvent } from '@shared/extensions/app-surface';
import type { BridgeCaller } from './app-bridge';
import { closeProgramResources } from './program-resource-lifetime';

/** Both ends in one process: the account's surfaces ask, over a call that copies what it carries, the window that opens them. */
const f = vi.hoisted(() => ({ windows: [] as unknown[], loading: undefined as Promise<void> | undefined, bridge: { bindAppSurface: vi.fn(async () => {}),
  unbindAppSurface: vi.fn(), updateAppSurfaceLayout: vi.fn(), updateAppSurfaceData: vi.fn() } }));
vi.mock('electron', () => ({
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 30, width: 1920, height: 1050 }, scaleFactor: 2 }) },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { id: 700 + f.windows.length, setWindowOpenHandler: vi.fn() });
    destroyed = false; visible = false; above: string[] = []; bounds: unknown;
    static getAllWindows = () => f.windows;
    constructor() { super(); f.windows.push(this); }
    setContentProtection() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {}
    loadURL = async () => { await f.loading; }; isDestroyed = () => this.destroyed; isVisible = () => this.visible;
    destroy() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.webContents.emit('destroyed'); }
    showInactive() { this.visible = true; } hide() { this.visible = false; } moveAbove(source: string) { this.above.push(source); }
    setBounds(bounds: unknown) { this.bounds = bounds; } getContentBounds = () => ({ x: 0, y: 0, width: 236, height: 44 });
  },
}));
vi.mock('./apps-root', () => ({ pageStorageAccount: () => 'account-a', appsService: () => ({ get: () => ({ rootDir: '/synthetic', manifest: { apiVersion: 66 } }),
  isEnabled: () => true, hasCapability: () => true, grantedHosts: () => [] }) }));
vi.mock('./app-session', () => ({ configureAppSession: vi.fn() }));
vi.mock('../app-pages/webview', async (load) => ({ ...await load<typeof import('../app-pages/webview')>(), resolveAppBridgePreload: () => '/synthetic/preload.cjs' }));
vi.mock('./projection-session', () => ({ projectionSessionProject: async () => 'project' }));
vi.mock('../sessions/session-events', () => ({ sessionEvents: { on: vi.fn() } }));
vi.mock('../projects/project-events', () => ({ projectEvents: { on: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./app-bridge', () => ({ openAppSurfaceHere: async (input: never) => { const host = await import('./app-surface-host'); return asWindow(() => host.openAppSurface(f.bridge, input)); } }));

vi.mock('./app-surface-host', async (load) => {
  const host = await load<typeof import('./app-surface-host')>();
  return { ...host, appSurfaceScreen: (args: unknown) => asWindow(() => host.appSurfaceScreen(args)) };
});

const { createInstalledAppSurfaces } = await import('./app-surface-host');
const { answerAppSurfaceRequest } = await import('./app-link-answers');
const { appSurfaceWindow, otherWindowsInUse } = await import('./app-surface-window');
const { takeBack } = await import('../lent-to-account');
type Window = EventEmitter & { visible: boolean; destroyed: boolean; above: string[]; bounds: unknown; webContents: EventEmitter & { id: number }; destroy(): void };
const surfaces = createInstalledAppSurfaces(f.bridge), bounds = { x: 0, y: 40, width: 236, height: 44 };
let heard: AppSurfaceEvent[];
const program = () => ({ kind: 'program', pageId: -1, extensionId: 'computer-use', callingSession: 'task', signal: new AbortController().signal,
  hear: (event: { event: AppSurfaceEvent }) => heard.push(event.event) }) as unknown as BridgeCaller;
const window = (index = 0) => f.windows[index] as Window;
const open = async () => {
  const { id } = surfaces.open(program(), { entry: 'control.html', bounds, visible: false, data: { state: 'driving' } });
  await vi.waitFor(() => expect(heard.some(event => event.id === id && event.type === 'display')).toBe(true));
  return id;
};
beforeEach(() => {
  f.windows.length = 0; f.loading = undefined; heard = []; vi.clearAllMocks(); vi.stubEnv('GUGU_SERVER_MODE', '0');
  windowOverLink({ appSurface: request => answerAppSurfaceRequest(request, 'account-a') });
});
afterEach(async () => { await closeProgramResources(-1); takeBack(); windowOverLink(null); vi.unstubAllEnvs(); });

it('opens the surface in the window, for the session that asked, and moves it where the App says', async () => {
  const id = await open();
  expect(f.bridge.bindAppSurface).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspace: 'session:task', surface: { id, data: { state: 'driving' }, decorative: false } }));
  expect(window().visible).toBe(false);
  await surfaces.update(program(), id, { bounds: { ...bounds, x: 100 }, visible: true, relativeTo: { windowId: '42' }, data: { state: 'paused' } });
  // Done once it is on screen: the App's next look at the window comes after it.
  expect([window().visible, window().above, window().bounds]).toEqual([true, ['window:42:0'], { ...bounds, x: 100 }]);
  expect(f.bridge.updateAppSurfaceData).toHaveBeenCalledWith(window().webContents.id, id, { state: 'paused' });
  expect(heard.at(-1)).toEqual({ id, type: 'display', shown: true });
  expect(await appSurfaceWindow()!({ op: 'screen', args: { bounds } })).toMatchObject({ workArea: { y: 30 }, scaleFactor: 2 });
});

it('hands what the person presses in it to the App, and refuses another page', async () => {
  const id = await open(), page = (pageId: number, session = 'task') => ({ kind: 'page', pageId, extensionId: 'computer-use', binding: { workspace: `session:${session}` } }) as unknown as BridgeCaller;
  surfaces.post(page(window().webContents.id), { action: 'stop' });
  expect(heard.at(-1)).toEqual({ id, type: 'message', message: { action: 'stop' } });
  expect(() => surfaces.post(page(9), { action: 'stop' })).toThrow('closed');
  expect(() => surfaces.post(page(window().webContents.id, 'other'), { action: 'stop' })).toThrow('closed');
});

it.each([
  ['the App closes it', async (id: string) => { surfaces.release(program(), id); }],
  ['the task ends', async () => { surfaces.closeScope({ sessionId: 'task' }); }],
  ['its page goes', async () => { window().destroy(); }],
  ['the account\'s process is gone', async () => { takeBack('account-b'); expect(window().destroyed).toBe(false); takeBack('account-a'); }],
  ['the window shows another account', async () => { takeBack(); }],
])('closes on both ends when %s', async (_when, end) => {
  const id = await open();
  await end(id);
  await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ id, type: 'closed' }));
  await vi.waitFor(() => expect(window().destroyed).toBe(true));
  expect(heard.filter(event => event.type === 'closed')).toHaveLength(1);
  await expect(surfaces.update(program(), id, { visible: true })).rejects.toThrow('not owned');
  await expect(answerAppSurfaceRequest({ op: 'call', id, method: 'update', args: { visible: true } }, 'account-a')).rejects.toThrow('window closed');
});

it('leaves no window behind when the App closes it while its page still loads', async () => {
  const loaded = Promise.withResolvers<void>();
  f.loading = loaded.promise;
  const { id } = surfaces.open(program(), { entry: 'control.html', bounds });
  await vi.waitFor(() => expect(f.bridge.bindAppSurface).toHaveBeenCalled());
  surfaces.release(program(), id);
  loaded.resolve();
  await vi.waitFor(() => expect(window().destroyed).toBe(true));
  expect(window().visible).toBe(false);
});

it('tells the App when the window goes away', async () => {
  const gone = Promise.withResolvers<never>();
  windowOverLink({ appSurface: request => request.op === 'events' ? gone.promise : answerAppSurfaceRequest(request, 'account-a') });
  const id = await open();
  gone.reject(Object.assign(new Error('The window closed its link'), { code: 'window_absent' }));
  await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ id, type: 'closed' }));
});

describe('while Computer Use is used, windows behind this one keep being drawn', () => {
  const shown = (opacity: number) => { const win = { opacity, getOpacity: () => win.opacity, setOpacity: (value: number) => { win.opacity = value; } }; f.windows.push(win); return win; };
  const on = (platform: string) => vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform);
  const asks = (account: string) => windowOverLink({ appSurface: request => answerAppSurfaceRequest(request, account) });
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each(['this process', 'the account\'s process'])('from %s: every window on screen, until 30 seconds without another use', async (from) => {
    on('darwin'); if (from === 'this process') windowOverLink(null);
    const main = shown(1), popOut = shown(1), leaving = shown(0), now = () => [main.opacity, popOut.opacity, leaving.opacity];
    await otherWindowsInUse();
    expect(now()).toEqual([0.999, 0.999, 0]);
    await vi.advanceTimersByTimeAsync(29_000);
    await otherWindowsInUse();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(now()).toEqual([0.999, 0.999, 0]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(now()).toEqual([1, 1, 0]);
  });
  it('ends with the last of two accounts, whichever process is gone by then', async () => {
    on('darwin'); const main = shown(1);
    asks('account-a'); await otherWindowsInUse();
    await vi.advanceTimersByTimeAsync(20_000);
    asks('account-b'); await otherWindowsInUse(); takeBack('account-a');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(main.opacity).toBe(0.999);
    takeBack('account-b');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(main.opacity).toBe(1);
  });
  it.each(['win32', 'linux'])('leaves %s alone', async (platform) => {
    on(platform); const main = shown(1);
    await otherWindowsInUse();
    expect(main.opacity).toBe(1);
  });
  it('does not fail the call when the window is gone', async () => {
    on('darwin'); windowOverLink({ appSurface: async () => { throw new Error('The window closed its link'); } });
    await expect(otherWindowsInUse()).resolves.toBeUndefined();
  });
});
