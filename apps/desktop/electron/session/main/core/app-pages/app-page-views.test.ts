import { expect, it, vi } from 'vitest';
import { mountAppPage } from './app-page-views';

const colors = vi.hoisted(() => [] as string[]);
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  WebContentsView: class {
    webContents = { id: 7, on: () => {}, once: () => {}, isDestroyed: () => false };
    setBackgroundColor(color: string) { colors.push(color); }
    setBorderRadius() {}
  },
}));
vi.mock('@main/app/window', () => ({ getMainWindow: () => null }));
vi.mock('@main/core/browser/browser-page-runtime', () => ({
  BrowserPageRuntime: class { host = null; moveTo() {} async navigate() {} },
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
it('keeps an App page’s view clear until its document paints', () => {
  mountAppPage({ pageId: 'page', partition: 'persist:app', url: 'about:blank', windowName: '', rect: { x: 0, y: 0, width: 1, height: 1 } });
  expect(colors.at(-1)).toBe('#00000000');
});
