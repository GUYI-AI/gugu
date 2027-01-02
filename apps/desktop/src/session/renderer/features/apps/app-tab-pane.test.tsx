// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppTabPane } from './app-tab-pane';
import { SurfaceShownContext } from '@/lib/retainedSurface';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  bindSurface: vi.fn(async () => ({ success: true })),
  retargetSurface: vi.fn(async () => ({ success: true })),
  reportLayout: vi.fn(async () => undefined),
  activate: vi.fn(async (): Promise<{ success: boolean; error?: string; data?: { partition: string; entryUrl: string } }> =>
    ({ success: true, data: { partition: 'persist:app', entryUrl: 'gugu-ext://app/index.html' } })),
}));

vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: h } }));
vi.mock('@/lib/sessionConversation', () => ({ useSessionConversation: () => null, useAgentFolderChat: () => null }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('./app-tab-toolbar', () => ({ AppTabToolbar: () => null }));
vi.mock('./installed-apps', () => ({ LOCAL_HOST: {}, useInstalledApps: () => ({ state: 'loading' }) }));
// The page is a view the main process holds (app-page-element.test.ts); here it is an element that answers as one.
vi.mock('./app-page-view', () => ({ AppPageView: ({ src, className, onPage }: { src: string; className: string; onPage: (element: never) => void }) =>
  <webview src={src} className={className} ref={onPage as never} /> }));

let root: Root;
let host: HTMLDivElement;

const pane = (tabId: string, filePath: string) => (
  <AppTabPane extensionId="app" tabKind="app.file" sessionId="task" tabId={tabId} filePath={filePath} />
);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
type Guest = HTMLElement & { getWebContentsId: () => number; setZoomFactor: (factor: number) => void };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

// Tabs of one kind share one pane and one webview: dom-ready fires once, so another tab has to move that live guest.
it('moves the loaded page to the file of the tab it now draws', async () => {
  act(() => root.render(pane('tab-a', '/w/a.md')));
  await settle();
  const webview = host.querySelector('webview') as HTMLElement & { getWebContentsId: () => number; setZoomFactor: (factor: number) => void };
  webview.getWebContentsId = () => 7;
  // The host zooms an App's page (#1816): the page gets its zoom on dom-ready.
  webview.setZoomFactor = vi.fn();
  await act(async () => { webview.dispatchEvent(new Event('dom-ready')); });
  await settle();
  expect(h.bindSurface).toHaveBeenCalledWith(expect.objectContaining({ webContentsId: 7, tabId: 'tab-a', filePath: '/w/a.md' }));

  act(() => root.render(pane('tab-b', '/w/b.md')));
  await settle();

  expect(host.querySelector('webview')).toBe(webview);
  expect(h.retargetSurface).toHaveBeenCalledWith(expect.objectContaining({ webContentsId: 7, tabId: 'tab-b', filePath: '/w/b.md' }));
  // Retargeting keeps the live page and its zoom binding: zoom was applied once, by the one dom-ready.
  expect(webview.setZoomFactor).toHaveBeenCalledTimes(1);
});

it('ignores a previous contribution when its activation finishes after the current contribution', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<typeof h.activate>>>();
  h.activate.mockReturnValueOnce(old.promise);
  const props = { extensionId: 'app', sessionId: 'task', tabId: 'tab' } satisfies Omit<ComponentProps<typeof AppTabPane>, 'tabKind'>;
  await act(async () => root.render(<AppTabPane {...props} tabKind="app.old" />));
  expect(host.textContent).toBe('apps.preparing');
  expect(host.querySelector('webview')).toBeNull();

  h.activate.mockResolvedValueOnce({ success: true, data: { partition: 'persist:new', entryUrl: 'gugu-ext://app/new.html' } });
  await act(async () => root.render(<AppTabPane {...props} tabKind="app.current" />));
  const current = host.querySelector('webview');
  expect(current?.getAttribute('src')).toBe('gugu-ext://app/new.html');

  await act(async () => { old.resolve({ success: false, error: 'old activation failed' }); });
  expect(host.querySelector('webview')).toBe(current);
  expect(host.textContent).not.toContain('apps.activationFailed');
  expect(h.activate).toHaveBeenCalledTimes(2);
});

it.each([
  ['refused', async () => ({ success: false, error: 'ENOENT: main.html' })],
  ['thrown', async () => { throw new Error('ENOENT: main.html'); }],
] as const)('says a file App tab could not start, without the host error: %s', async (_, answer) => {
  h.activate.mockImplementationOnce(answer);
  await act(async () => root.render(pane('tab', '/w/a.md')));
  expect(host.textContent).toBe('apps.activationFailed');
});

it('reports changed visibility for the same already-bound guest without rebinding it', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const hitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] });
  const draw = (shown: boolean) => (
    <SurfaceShownContext.Provider value={shown}>{pane('tab', '/w/a.md')}</SurfaceShownContext.Provider>
  );
  try {
    await act(async () => root.render(draw(true)));
    const webview = host.querySelector('webview') as Guest;
    webview.getWebContentsId = () => 7;
    webview.setZoomFactor = vi.fn();
    vi.spyOn(host.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 180, 100));
    vi.spyOn(webview, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 18, 120, 80));
    await act(async () => webview.dispatchEvent(new Event('dom-ready')));
    expect(h.reportLayout).toHaveBeenLastCalledWith(expect.objectContaining({ webContentsId: 7, visible: true }));

    await act(async () => root.render(draw(false)));
    expect(h.reportLayout).toHaveBeenLastCalledWith(expect.objectContaining({ webContentsId: 7, visible: false }));
    expect(host.querySelector('webview')).toBe(webview);
    expect(h.bindSurface).toHaveBeenCalledOnce();
    expect(h.activate).toHaveBeenCalledOnce();
  } finally {
    if (hitTest) Object.defineProperty(document, 'elementsFromPoint', hitTest);
    else Reflect.deleteProperty(document, 'elementsFromPoint');
    visibility.mockRestore();
  }
});

// The page stays where it is; only the clip it is drawn through scrolls, onto the part an open overlay covers.
it('reports a page whose clip scrolls under an open overlay as occluded in its first report', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const hitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  // An open popover (marked, @@@occluder-set) over the lower half: the scroll that brings the clip there looks at once.
  const overlay = document.body.appendChild(document.createElement('div'));
  overlay.setAttribute('data-slot', 'popover-popup');
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 200, 400, 200));
  try {
    await act(async () => root.render(pane('tab', '/w/a.md')));
    const webview = host.querySelector('webview') as Guest;
    webview.getWebContentsId = () => 7;
    webview.setZoomFactor = vi.fn();
    // The overlay covers the lower half of the page.
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true,
      value: (_x: number, y: number) => (y >= 200 ? [overlay, webview] : [webview]) });
    const clip = vi.spyOn(host.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 200));
    vi.spyOn(webview, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400));
    await act(async () => webview.dispatchEvent(new Event('dom-ready')));
    expect(h.reportLayout).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true, occluded: false }));

    h.reportLayout.mockClear();
    clip.mockReturnValue(new DOMRect(0, 200, 400, 200));
    document.dispatchEvent(new Event('scroll'));
    expect(h.reportLayout).toHaveBeenCalledOnce();
    expect(h.reportLayout).toHaveBeenLastCalledWith(expect.objectContaining({
      visible: true, occluded: true, clip: { x: 0, y: 200, width: 400, height: 200 } }));
  } finally {
    overlay.remove();
    if (hitTest) Object.defineProperty(document, 'elementsFromPoint', hitTest);
    else Reflect.deleteProperty(document, 'elementsFromPoint');
    visibility.mockRestore();
  }
});
