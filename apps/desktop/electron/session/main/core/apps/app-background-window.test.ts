import { beforeEach, expect, it, vi } from 'vitest';
import { showWindowBackgrounds, stopAllAppBackgrounds, syncAppBackgrounds, quitApp, appOpened } from './app-background';
import { runningAppBackgrounds } from './app-background-registry';

const h = vi.hoisted(() => ({ opened: [] as { destroyed: boolean }[], told: vi.fn(async () => {}), account: false }));
vi.mock('electron', () => ({
  BrowserWindow: class {
    destroyed = false;
    webContents = { id: h.opened.length + 1, send: vi.fn(), on: vi.fn(), setWindowOpenHandler: vi.fn() };
    constructor() { h.opened.push(this); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  },
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./server-app-background', () => ({ serverAppBackground: vi.fn() }));
vi.mock('./app-session', () => ({ configureAppSession: vi.fn() }));
vi.mock('../app-pages/webview', () => ({ resolveAppBridgePreload: () => '/preload.js', hardenAppDocumentPreferences: vi.fn() }));
vi.mock('./app-page-link', () => ({ postToWindow: vi.fn() }));
vi.mock('./app-window-link', () => ({ windowRunsBackgrounds: () => h.account, tellWindowBackgrounds: h.told }));
vi.mock('./app-bridge', () => ({ stopPageWatches: vi.fn() }));
vi.mock('./apps-root', () => {
  const app = { manifest: { id: 'demo', apiVersion: 1, background: { entry: 'bg.html' } }, rootDir: '/demo' };
  return { pageStorageAccount: () => null, appsService: () => ({
    list: () => ({ extensions: [app] }), get: () => app,
    isInstalled: (id: string) => id === 'demo', isEnabled: () => true, grantedHosts: () => [],
  }) };
});

beforeEach(() => { stopAllAppBackgrounds(); h.opened.length = 0; h.account = false; h.told.mockClear(); });

it('in an account’s process, names the Apps to the window and opens no window itself', () => {
  h.account = true;
  syncAppBackgrounds();
  expect(h.opened).toHaveLength(0);
  expect(h.told).toHaveBeenLastCalledWith(['demo']);
  expect(runningAppBackgrounds()).toEqual([['demo', expect.any(Number)]]);
  expect(runningAppBackgrounds()[0]![1]).toBeLessThan(0);
  quitApp('demo');
  expect(h.told).toHaveBeenLastCalledWith([]);
  appOpened('demo');
  expect(h.told).toHaveBeenLastCalledWith(['demo']);
});

it('in the window, runs what the account’s process named, once it names them, after a switch too', () => {
  showWindowBackgrounds(['demo', 'gone'], 'a');
  showWindowBackgrounds(['demo'], 'a');
  expect(h.opened).toHaveLength(1);
  // Away (window-host-boot.ts stops them all) and back: the account has a new process, which names them again.
  stopAllAppBackgrounds();
  expect(h.opened[0]!.destroyed).toBe(true);
  showWindowBackgrounds(['demo'], 'a again');
  expect(h.opened).toHaveLength(2);
  showWindowBackgrounds([], 'a again');
  expect(h.opened[1]!.destroyed).toBe(true);
});

it('in the window, loads the pages anew when the account’s process is another one', () => {
  showWindowBackgrounds(['demo'], 'first');
  showWindowBackgrounds(['demo'], 'first');
  expect(h.opened).toHaveLength(1);
  showWindowBackgrounds(['demo'], 'second');
  expect([h.opened.length, h.opened[0]!.destroyed, h.opened[1]!.destroyed]).toEqual([2, true, false]);
});
