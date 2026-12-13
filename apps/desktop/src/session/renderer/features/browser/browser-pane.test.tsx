// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clickElement, createReactHarness } from '../../../../../../../tests/support/testHarness';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { StandaloneBrowserPane } from './browser-pane';
import { browserSessionStore } from './browser-session-store';
import { BrowserUrlResolverContext, type BrowserUrlResolver } from './browser-url-resolver';

const ipc = vi.hoisted(() => ({
  registerSession: vi.fn(),
  navigatePage: vi.fn(),
  setActiveBrowser: vi.fn(),
}));
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/ipc')>(),
  rpc: {
    browser: ipc,
    appSettings: { getWithMeta: async () => ({ value: {}, defaults: {}, overrides: {} }) },
  },
  events: { on: () => () => undefined, emit: () => undefined },
}));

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
