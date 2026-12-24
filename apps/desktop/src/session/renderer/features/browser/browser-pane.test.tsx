// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clickElement, createReactHarness } from '../../../../../../../tests/support/testHarness';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { PreviewServerStore } from '../sessions/stores/preview-server-store';
import { BrowserPane, StandaloneBrowserPane } from './browser-pane';
import { browserSessionStore } from './browser-session-store';
import { BrowserUrlResolverContext, type BrowserUrlResolver } from './browser-url-resolver';

const ipc = vi.hoisted(() => ({
  registerSession: vi.fn(),
  agentState: async () => ({ state: 'idle' }),
  navigatePage: vi.fn(),
  listForWorkspace: vi.fn(),
  setActiveBrowser: vi.fn(),
}));
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/ipc')>(),
  rpc: {
    browser: ipc,
    previewServers: { listForWorkspace: ipc.listForWorkspace },
    appSettings: { getWithMeta: async () => ({ value: {}, defaults: {}, overrides: {} }) },
  },
  events: { on: () => () => undefined, emit: () => undefined },
}));

let previews: PreviewServerStore;
vi.mock('@renderer/features/tabs/pane-context', () => ({
  usePaneContext: () => ({ paneId: 'pane', pane: { ctx: { place: { kind: 'session' } } } }),
}));
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'fixture-project', sessionId: 'session' }),
  useWorkspaceViewModel: () => ({ previewServers: previews }),
  useWorkspaceSurface: () => ({ get previewServerUrls() { return previews.urls; } }),
}));
vi.mock('../sessions/pane-empty-state', () => ({ useSessionWorkspaceActions: () => [] }));

vi.mock('./browser-page-surface', async () => {
  const { useLayoutEffect, useRef } = await import('react');
  const { BrowserPageHandle } = await import('./browser-page-handle');
  return {
    BrowserPageSurface({ browserId, covered, initialUrl, onHandle }: Parameters<typeof import('./browser-page-surface').BrowserPageSurface>[0]) {
      const ref = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        onHandle(new BrowserPageHandle(browserId, ref.current!));
        return () => onHandle(null);
      }, [browserId, onHandle]);
      return <div ref={ref} data-native-browser="" data-covered={covered} data-src={initialUrl} />;
    },
  };
});

let harness: ReturnType<typeof createReactHarness>;
let browserId: string;
const requestedUrl = 'http://localhost:3000/';
const forwardedUrl = 'http://127.0.0.1:50000/';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  ipc.registerSession.mockReset().mockResolvedValue({ success: true });
  ipc.navigatePage.mockReset().mockResolvedValue(undefined);
  ipc.setActiveBrowser.mockReset().mockResolvedValue(undefined);
  harness = createReactHarness();
  browserId = browserSessionStore.createSession({
    projectId: 'fixture-project', workspaceId: 'fixture-workspace', sessionId: '', initialUrl: requestedUrl,
  }).browserId;
});

afterEach(() => {
  harness.cleanup();
  browserSessionStore.removeSession(browserId);
  vi.unstubAllGlobals();
});

it('uses a blank native mount and loads the forwarded URL once registration finishes', async () => {
  const registered = Promise.withResolvers<{ success: true }>();
  ipc.registerSession.mockReturnValueOnce(registered.promise);
  const pending = Promise.withResolvers<{ url: string }>();
  const resolve: BrowserUrlResolver = vi.fn(() => pending.promise);
  await harness.render(<BrowserUrlResolverContext.Provider value={resolve}>
    <StandaloneBrowserPane browserId={browserId} visible />
  </BrowserUrlResolverContext.Provider>);

  expect(harness.container.querySelector('[data-native-browser]')).toBeNull();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(requestedUrl, browserId);
  expect(ipc.navigatePage).not.toHaveBeenCalled();

  await act(async () => { pending.resolve({ url: forwardedUrl }); });
  expect(ipc.navigatePage).not.toHaveBeenCalled();
  await act(async () => { registered.resolve({ success: true }); });
  expect(harness.container.querySelector('[data-native-browser]')?.getAttribute('data-src')).toBe('about:blank');
  expect(ipc.navigatePage).toHaveBeenCalledExactlyOnceWith({ browserId, url: forwardedUrl });
  expect(browserSessionStore.getSession(browserId)?.currentUrl).toBe(forwardedUrl);
});

it('loads the forwarded URL when forwarding finishes after the page attached', async () => {
  const pending = Promise.withResolvers<{ url: string }>();
  const resolve: BrowserUrlResolver = vi.fn(() => pending.promise);
  await harness.render(<BrowserUrlResolverContext.Provider value={resolve}>
    <StandaloneBrowserPane browserId={browserId} visible />
  </BrowserUrlResolverContext.Provider>);
  expect(harness.container.querySelector('[data-native-browser]')).not.toBeNull();

  await act(async () => { pending.resolve({ url: forwardedUrl }); });
  expect(ipc.navigatePage).toHaveBeenCalledExactlyOnceWith({ browserId, url: forwardedUrl });
});

it('covers the native surface on a forwarding error and retries the same address', async () => {
  const resolve = vi.fn<BrowserUrlResolver>()
    .mockResolvedValueOnce({ error: 'Fixture forwarding failed' })
    .mockResolvedValueOnce({ url: forwardedUrl });
  await harness.render(<BrowserUrlResolverContext.Provider value={resolve}>
    <StandaloneBrowserPane browserId={browserId} visible />
  </BrowserUrlResolverContext.Provider>);

  expect(browserSessionStore.getSession(browserId)?.loadError?.description).toBe('Fixture forwarding failed');
  const nativeSurface = harness.container.querySelector('[data-native-browser]');
  expect(nativeSurface?.getAttribute('data-covered')).toBe('true');
  expect(ipc.navigatePage).not.toHaveBeenCalled();

  const reload = [...harness.container.querySelectorAll('button')]
    .find((button) => button.textContent === translateSessionMessage('browser.reload'))!;
  await clickElement(reload);
  expect(resolve.mock.calls).toEqual([[requestedUrl, browserId], [requestedUrl, browserId]]);
  expect(ipc.navigatePage).toHaveBeenCalledExactlyOnceWith({ browserId, url: forwardedUrl });
  expect(nativeSurface?.getAttribute('data-covered')).toBe('false');
});

it.each([1, 2])('recovers the local address after %i failed reads, once per visible start page', async (failures) => {
  const ids = { projectId: 'fixture-project', workspaceId: 'fixture-workspace' };
  const first = Promise.withResolvers<never>();
  ipc.listForWorkspace.mockReset().mockReturnValueOnce(first.promise);
  if (failures === 2) ipc.listForWorkspace.mockRejectedValueOnce(new Error('unavailable'));
  ipc.listForWorkspace.mockResolvedValue([{ ...ids, id: 'local', host: 'localhost', port: 3789, protocol: 'http:', urlPath: '/' }]);
  previews = new PreviewServerStore(ids);
  browserSessionStore.updateSession(browserId, { currentUrl: 'about:blank' });
  const show = (visible: boolean) => harness.render(<BrowserPane browserId={browserId} visible={visible} />);
  try {
    previews.start();
    await show(failures === 1);
    await act(async () => { first.reject(new Error('timeout')); });
    if (failures === 2) {
      expect(ipc.listForWorkspace).toHaveBeenCalledExactlyOnceWith(ids);
      await show(true);
      await show(true);
      expect(ipc.listForWorkspace).toHaveBeenCalledTimes(2);
      await show(false);
      await show(true);
    }
    expect(harness.container.textContent).toContain('localhost:3789');
    await show(false);
    await show(true);
    expect(ipc.listForWorkspace).toHaveBeenCalledTimes(failures + 1);
  } finally {
    previews.dispose();
  }
});
