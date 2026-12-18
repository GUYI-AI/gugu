import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { browserPageEventChannel, type BrowserPageEventType } from '@shared/events/browserEvents';
import { StandaloneBrowserPane } from '@renderer/features/browser/browser-pane';
import { browserSessionStore } from '@renderer/features/browser/browser-session-store';
import { AppPage } from '@renderer/features/apps/app-view-layer';
import { appViewStore, residentPageKey, residentPlace } from '@renderer/features/apps/app-view-store';
import type { ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import { Sheet } from '@/components/ui/Sheet';
import '@/styles/tokens.css';
import '@renderer/index.css';

// A browser tab's page is Chrome's picture drawn in the page layer; whatever the UI lays over it (start page, load error)
// covers it in the DOM. The start page must not step aside for the tab's own about:blank load. An App page is still a
// native view drawn above the UI, so it only stays hidden under an overlay while its placeholder reports `occluded`.

const ipc = vi.hoisted(() => {
  const listeners = new Map<unknown, Set<(payload: unknown) => void>>();
  const browser: Record<string, ReturnType<typeof vi.fn>> = {};
  const proxy = new Proxy(browser, { get: (target, key: string) => (target[key] ??= vi.fn(async () => undefined)) });
  const extensions = {
    list: vi.fn(async () => ({ success: true, data: { extensions: [], invalid: [] } })),
    activate: vi.fn(async () => ({ success: true, data: { partition: 'app-cover', entryUrl: 'about:blank' } })),
    bindSurface: vi.fn(async () => ({ success: true })),
    reportLayout: vi.fn(async (_metrics: ExtensionSurfaceMetrics & { webContentsId: number }) => ({ success: true })),
  };
  const rpc = new Proxy({ browser: proxy, extensions }, { get: (target, key: string) => (
    key === 'browser' || key === 'extensions' ? target[key] : new Proxy({}, { get: () => vi.fn(async () => undefined) })
  ) });
  return { listeners, browser: proxy, extensions, rpc };
});
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/ipc')>(),
  rpcOn: () => ipc.rpc,
  events: {
    on: (channel: unknown, listener: (payload: unknown) => void) => {
      const set = ipc.listeners.get(channel) ?? new Set();
      ipc.listeners.set(channel, set);
      set.add(listener);
      return () => set.delete(listener);
    },
    emit: () => {},
  },
  rpc: ipc.rpc,
}));

const blank = { url: 'about:blank', title: '', canGoBack: false, canGoForward: false };
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zUkAAAAASUVORK5CYII=';
let harness: ReturnType<typeof createReactHarness>;

beforeEach(async () => {
  await page.viewport(900, 700);
  ipc.listeners.clear();
  vi.clearAllMocks();
  ipc.browser.registerSession.mockResolvedValue({ success: true });
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: false, state: blank });
  ipc.browser.snapshotPage.mockResolvedValue({ dataUrl: image });
  harness = createReactHarness();
});
afterEach(() => harness.cleanup());

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

async function emitPage(browserId: string, type: BrowserPageEventType, detail: Record<string, unknown> = {}) {
  await act(async () => {
    for (const listener of ipc.listeners.get(browserPageEventChannel) ?? []) listener({ browserId, type, detail, state: blank });
  });
}

it('keeps the start page over a new tab while the tab loads its own blank page', async () => {
  const session = browserSessionStore.createSession({ projectId: 'chat', workspaceId: 'start-cover', sessionId: '', initialUrl: 'about:blank' });
  await harness.render(<div style={{ position: 'fixed', inset: 0 }}><StandaloneBrowserPane browserId={session.browserId} visible /></div>);
  await until('the page is mounted under the start page', () => ipc.browser.mountPage.mock.calls.length > 0);
  const placeholder = harness.container.querySelector<HTMLElement>('[data-browser-page]')!;
  const layer = placeholder.parentElement!;
  const covers = () => [...layer.children].filter((child) => child !== placeholder && child.classList.contains('absolute'));
  expect(covers()).toHaveLength(1);
  const removed: Node[] = [];
  const watch = new MutationObserver((records) => { for (const record of records) removed.push(...record.removedNodes); });
  watch.observe(layer, { childList: true });

  // What the main process reports for a new tab: its first navigation is to about:blank.
  await emitPage(session.browserId, 'did-start-loading');
  for (let i = 0; i < 3; i++) await nextFrame();
  await emitPage(session.browserId, 'did-navigate', { url: 'about:blank' });
  await emitPage(session.browserId, 'dom-ready');
  await emitPage(session.browserId, 'did-stop-loading');
  for (let i = 0; i < 3; i++) await nextFrame();

  watch.disconnect();
  expect(removed, 'the start page left the screen during the blank load').toEqual([]);
  expect(covers()).toHaveLength(1);
});

it('reports a portalled App guest covered by its raised Sheet on the first scroll frames', async () => {
  const kind = 'app-cover.main';
  const place = { chatId: 'chat', tabId: 'app-cover-tab' };
  const layer = { current: harness.container };
  // As in the workspace, the App's resident layer is a sibling of the Sheet portal.
  Object.assign(layer.current.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  await harness.render(<>
    <Sheet onClose={() => {}} desktopWidth="520px" desktopHeight="390px" zIndex={5000} testId="app-cover-sheet">
      <div data-page-modal="app-cover">
        <div data-testid="app-cover-scroll" style={{ position: 'absolute', inset: 0, overflow: 'auto' }}>
          <div style={{ position: 'relative', height: 900 }}>
            <div data-testid="app-cover-claim" style={{ position: 'absolute', left: 105, top: 130, width: 270, height: 140 }} />
          </div>
        </div>
      </div>
    </Sheet>
    <AppPage extensionId="app-cover" kind={kind} pageKey={residentPageKey(kind, residentPlace(place))} layerRef={layer} />
  </>);
  const popup = document.querySelector<HTMLElement>('[data-testid="app-cover-sheet"]')!;
  const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-backdrop"]')!;
  const viewport = popup.closest<HTMLElement>('[data-slot="dialog-viewport"]')!;
  const scroller = popup.querySelector<HTMLElement>('[data-testid="app-cover-scroll"]')!;
  const claim = popup.querySelector<HTMLElement>('[data-testid="app-cover-claim"]')!;
  try {
    act(() => { appViewStore.claim(kind, { ...place, element: claim }); });
    await until('the resident App guest mounts', () => !!layer.current.querySelector('webview'));
    const guest = layer.current.querySelector<HTMLElement>('webview')!;
    // Chromium renders an unknown element here; Electron gives its guest an embedding box and these methods.
    guest.style.display = 'block';
    Object.assign(guest, { getWebContentsId: () => 654, setZoomFactor: () => {} });
    await act(async () => {
      guest.dispatchEvent(new Event('dom-ready'));
      guest.dispatchEvent(Object.assign(new Event('ipc-message'), { channel: 'gugu-page-painted' }));
    });
    const reports = () => ipc.extensions.reportLayout.mock.calls.map(([metrics]) => metrics);
    // Let the initial resize-follow finish; prime the watcher while the guest is still in front of the backdrop.
    const frames = async (count: number) => { for (let i = 0; i < count; i++) await nextFrame(); };
    await frames(14);
    await until('the guest is visible before raising the Sheet', () => reports().at(-1)?.visible === true && reports().at(-1)?.occluded === false);
    expect(viewport.parentElement).toBe(backdrop.parentElement);
    expect(popup.contains(claim)).toBe(true);
    expect(popup.contains(guest)).toBe(false);
    const stackAtClaim = () => {
      const { x, y, width, height } = claim.getBoundingClientRect();
      return document.elementsFromPoint(x + width / 2, y + height / 2);
    };
    expect(stackAtClaim()).toContain(guest);
    expect(stackAtClaim().indexOf(guest)).toBeLessThan(stackAtClaim().indexOf(backdrop));
    const beforeY = reports().at(-1)?.y;
    if (beforeY === undefined) throw new Error('The visible App guest has no reported vertical position');
    ipc.extensions.reportLayout.mockClear();

    // Raise the existing Sheet (not a new overlay), then actually scroll its claim in the same turn.
    backdrop.style.zIndex = '5100';
    viewport.style.zIndex = '5100';
    scroller.scrollTop = 60;
    const stack = stackAtClaim();
    expect(stack.indexOf(claim)).toBeGreaterThanOrEqual(0);
    expect(stack.indexOf(backdrop)).toBeGreaterThan(stack.indexOf(claim));
    // Base UI may leave the covered guest on the hit stack or remove it from that stack entirely.
    expect(stack.indexOf(guest) < 0 || stack.indexOf(guest) > stack.indexOf(backdrop)).toBe(true);
    await frames(2);

    const atNewPlace = reports().filter(report => report.y === beforeY - 60);
    expect(atNewPlace.at(-1), 'report for the scrolled guest, within two frames').toMatchObject({ visible: true, occluded: true });
  } finally {
    act(() => appViewStore.forgetOpened(kind));
  }
});
