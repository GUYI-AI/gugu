import { expect, it, vi } from 'vitest';
import { layoutAppPage, mountAppPage } from './app-page-views';

const h = vi.hoisted(() => ({
  colors: [] as string[],
  heard: new Map<string, Array<(...args: unknown[]) => void>>(),
  layout: vi.fn(),
  host: { isDestroyed: () => false, on: () => {}, getContentSize: () => [800, 600], webContents: { on: () => {}, getZoomFactor: () => 1 } },
}));
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  WebContentsView: class {
    webContents = {
      id: 7,
      on: (type: string, listener: (...args: unknown[]) => void) => { h.heard.set(type, [...h.heard.get(type) ?? [], listener]); },
      once: () => {},
      isDestroyed: () => false,
    };
    setBackgroundColor(color: string) { h.colors.push(color); }
    setBorderRadius() {}
  },
}));
vi.mock('@main/app/window', () => ({ getMainWindow: () => h.host }));
vi.mock('@main/core/browser/browser-page-runtime', () => ({
  BrowserPageRuntime: class {
    host: unknown = null;
    layout = h.layout;
    moveTo(host: unknown) { this.host = host; }
    async navigate() {}
  },
}));
vi.mock('@main/core/apps/apps-root', () => ({ pageStorageAccount: () => 'account' }));
vi.mock('@main/lib/events', () => ({ events: { emit: () => {} } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: () => {} } }));
vi.mock('@shared/extensions/partition', () => ({ isAppPartition: () => true }));
vi.mock('../../../../foundation/window-layers', () => ({ raiseWindowLayers: () => {} }));
vi.mock('../../../../foundation/devtools-lock', () => ({ hardenWebPreferences: (preferences: unknown) => preferences }));
vi.mock('../../../../foundation/view-page-host', () => ({ setViewPageHosts: () => {} }));
vi.mock('../../app/webview-policy', () => ({ bindAppPageShortcuts: () => {} }));
vi.mock('./partitions', () => ({ configuredAppIds: () => [] }));
vi.mock('./webview', () => ({
  hardenAppDocumentPreferences: () => {},
  resolveAppBridgePreload: () => '/bridge.js',
  validateAppWebviewAttach: () => ({ ok: true, partition: 'persist:app', url: 'about:blank' }),
}));

// The host's loading mark is under the view: the view stays clear until the App's document draws over it.
it('keeps an App page’s view clear while its document loads, shown where its box is', () => {
  const rect = { x: 0, y: 0, width: 300, height: 200 };
  const clear = (at: string) => expect(h.colors.at(-1), at).toBe('#00000000');
  mountAppPage({ pageId: 'page', partition: 'persist:app', url: 'about:blank', windowName: '', rect });
  clear('mounted');
  // Its box is on screen while the document is still loading.
  layoutAppPage({ pageId: 'page', windowName: '', rect, mode: 'shown', radius: 0 });
  expect(h.layout).toHaveBeenLastCalledWith(rect, true);
  clear('shown');
  for (const [type, ...args] of [['dom-ready'], ['did-finish-load'], ['ipc-message', 'gugu-page-painted']] as const) {
    expect(h.heard.get(type), type).toBeDefined();
    for (const listener of h.heard.get(type)!) listener({}, ...args);
    clear(type);
  }
});
