// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketDownloadProgress } from '@shared/extensions/market';
import { marketDownloadProgressChannel } from '@shared/extensions/marketEvents';
import { until } from '../../../../../../../../tests/support/awaitCondition';
import { followRendererSession, queryClient } from '@/lib/replica';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The App page's readings where a read fails or cannot be asked: another machine offline draws what was read of it; a
// market read that failed is said with a retry, ❌ an endless skeleton; loading more asks one page and keeps the rows drawn.
const h = vi.hoisted(() => {
  const item = (id: string) => ({
    manifest: { id, name: `App ${id}`, version: '1.0.0', apiVersion: 25, defaultLocale: 'en', entry: 'index.html', contributes: { tabs: [{ name: 'main', title: id }] } },
    ref: { extensionId: id, version: '1.0.0' },
    cloud: {
      version: '1.0.0', bundleSha256: 'a'.repeat(64), bundleBytes: 10, apiVersion: 25, minAppVersion: '0.1.0', releaseNotes: '',
      publishedAt: '2026-10-01T00:00:00Z', firstPublishedAt: '2026-10-01T00:00:00Z', iconUrl: null, deprecated: null, compat: null,
      newerNeedsApp: null, source: { repo: 'r', path: 'p', commit: 'c' }, featured: false, firstRun: false,
    },
  });
  const page = (ids: string[], at: number, hasMore: boolean) => ({
    success: true,
    data: { extensions: ids.map(item), invalid: [], errorKind: null, error: null, total: 4, page: at, hasMore, fetchedAt: '2026-10-16T01:00:00.000Z' },
  });
  const answer = (data: unknown) => async (): Promise<{ success: boolean; data?: unknown; error?: string }> => ({ success: true, data });
  const manifest = (id: string) => ({ id, name: id, version: '1.0.0', apiVersion: 25, defaultLocale: 'en', entry: 'index.html', permissions: { capabilities: ['files:read'], network: [] }, contributes: { tabs: [{ name: 'main', title: id }] } });
  const api = {
    list: vi.fn(answer({ extensions: [manifest('notes')], invalid: [], icons: {}, disabled: [] })),
    variants: vi.fn(answer({ active: 'upstream', variants: [], behind: null })),
    revoked: vi.fn(answer({})),
    agentStatus: vi.fn(answer({})),
    marketUpdates: vi.fn(answer({ checkedAt: '2026-10-16T00:00:00.000Z', updates: {}, yanked: {}, deprecated: {} })),
    market: vi.fn(),
    marketRefresh: vi.fn(async () => ({ success: true, data: { outcome: 'unchanged', fetchedAt: '2026-10-16T01:00:00.000Z' } })),
    marketEntry: vi.fn(async () => ({ success: false, error: 'offline' })),
    setPermissionGranted: vi.fn(),
    installFromMarket: vi.fn(),
    marketHistory: vi.fn(answer([])),
    marketListing: vi.fn(answer({ about: { en: 'About' }, screenshots: [] })),
  };
  const host = { key: 'remote:x', online: true, remote: true };
  const onEvent = vi.fn<(channel: unknown, listener: (value: MarketDownloadProgress) => void) => () => void>(() => () => undefined);
  const ranking = vi.fn(async (): Promise<{ data: { app_id: string; score: number }[]; error: null }> => ({ data: [], error: null }));
  return { item, page, api, host, onEvent, ranking };
});

vi.mock('@/lib/connection', () => import('../../../../../../../../tests/support/quietConnection'));
vi.mock('@/lib/supabase', () => ({ chatDb: { rpc: (name: string) => name === 'market_install_ranking' ? h.ranking() : Promise.resolve({ data: [], error: null }) }, getCurrentAuthUserId: async () => 'test-account', identityDb: {} }));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { extensions: {}, app: {} },
  rpcOn: () => ({ extensions: h.api }),
  events: { on: () => () => undefined },
  onMachineEvent: () => () => undefined,
}));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => vi.fn() }));
vi.mock('@renderer/features/apps/register-app-tabs', () => ({ registerInstalledAppTabs: vi.fn() }));
vi.mock('@renderer/features/library/library-host', async () => ({
  useLibraryHost: () => ({
    extensions: { key: h.host.key, api: h.api, onEvent: h.onEvent, local: !h.host.remote, pickFolder: vi.fn() },
    remote: h.host.remote ? { deviceLabel: 'Studio', online: h.host.online, lastSeenAt: null, hostKind: 'desktop' } : undefined,
  }),
}));

const { SessionLocalizationProvider } = await import('@renderer/localization/localization-provider');
const { AppsSettingsCard } = await import('./AppsSettingsCard');
const { appState } = await import('@renderer/lib/stores/app-state');
const { openAppsLocation } = await import('@renderer/features/apps/apps-location');
const { marketChanged } = await import('@renderer/features/apps/market-replicas');

describe('the App page when a read fails or cannot be asked', () => {
  let root: Root;
  const turn = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const click = (node: Element) => act(async () => void node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  const alert = () => document.querySelector('[data-testid="apps-market-panel"] [role="alert"]');
  const cards = () => [...document.querySelectorAll('[data-testid="apps-market-panel"] [data-testid^="app-card-"]')]
    .map((node) => node.getAttribute('data-testid')!.replace('app-card-', ''));

  async function open(renderInstalledApps?: (items: readonly { id: string }[]) => null) {
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: new QueryClient() }, React.createElement(SessionLocalizationProvider, null,
        React.createElement(AppsSettingsCard, renderInstalledApps ? { renderInstalledApps } : {}))));
    });
  }

  beforeEach(() => {
    followRendererSession('SIGNED_IN', 'me');
    // The market's top card turns by itself; jsdom has no media queries.
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = '<div id="root"></div>';
    localStorage.clear();
    sessionStorage.clear();
    h.host.key = `remote:host-${Math.random()}`;
    h.host.online = true;
    h.host.remote = true;
    h.api.market.mockReset().mockResolvedValue(h.page(['one', 'two'], 0, false));
    h.api.revoked.mockReset().mockResolvedValue({ success: true, data: {} });
    // Where on the Apps page is app-wide (apps-location): every case starts on its first tab, nothing open.
    appState.navigation.updateViewParams('apps', () => ({}));
    appState.history.prune(() => true);
    root = createRoot(document.getElementById('root') as HTMLDivElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.replaceChildren();
  });

  it('another machine gone offline: its Apps read before stay listed (read-only), it is not asked again', async () => {
    // The installed Apps as the Installed sheet lists them (the card's inventory mode).
    let listed: string[] = [];
    const list = (items: readonly { id: string }[]) => { listed = items.map((item) => item.id); return null; };
    await open(list);
    await until('its Apps listed', () => listed, (ids) => ids.includes('notes'));
    const asked = h.api.list.mock.calls.length;
    h.host.online = false;
    await open(list);
    await turn();
    expect(listed).toContain('notes');
    expect(h.api.list).toHaveBeenCalledTimes(asked);
  });

  it('reuses a fresh complete shelf and revalidates an older one without hiding its rows', async () => {
    const first = () => h.api.market.mock.calls.filter(([args]) => args.query === '');
    await open();
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    await expect.poll(cards).toHaveLength(2);
    const drawn = cards();
    expect(first()).toHaveLength(1);
    await act(async () => root.render(null));
    await open();
    await turn();
    expect(cards()).toEqual(drawn);
    expect(first()).toHaveLength(1);
    expect(h.api.marketRefresh).toHaveBeenCalledTimes(1);

    await act(async () => root.render(null));
    const now = Date.now();
    const time = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    const next = Promise.withResolvers<ReturnType<typeof h.page>>();
    try {
      h.api.market.mockImplementationOnce(() => next.promise);
      await open();
      await expect.poll(() => first().length).toBe(2);
      expect(cards()).toEqual(drawn);
      await act(async () => next.resolve(h.page(['new'], 0, false)));
      await expect.poll(cards).toEqual(['new']);
    } finally {
      time.mockRestore();
    }
  });

  it('invalidates just once when the host changes its catalog while the market is closed', async () => {
    await open();
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    await expect.poll(cards).toHaveLength(2);
    await act(async () => root.render(null));
    const changed = '2026-10-16T02:00:00.000Z';
    expect(marketChanged(h.host.key, '2026-10-16T01:00:00.000Z')).toBe(false);
    expect(marketChanged(h.host.key, changed)).toBe(true);
    expect(marketChanged(h.host.key, changed)).toBe(false);
    expect(h.api.market).toHaveBeenCalledTimes(1);
    h.api.market.mockResolvedValueOnce(h.page(['updated'], 0, false));
    await open();
    await expect.poll(cards).toEqual(['updated']);
    expect(h.api.market).toHaveBeenCalledTimes(2);
  });

  it('restores the ranked shelf before either background read returns after a restart', async () => {
    followRendererSession('SIGNED_IN', 'returning');
    h.ranking.mockResolvedValueOnce({ data: [{ app_id: 'two', score: 10 }], error: null });
    await open();
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    await expect.poll(cards).toEqual(['two', 'one']);
    await act(async () => root.render(null));
    // Restart with only the persisted storage. No live query or observer survives.
    const disk = { ...localStorage };
    followRendererSession('SIGNED_OUT', null);
    queryClient.clear();
    for (const [key, value] of Object.entries(disk)) localStorage.setItem(key, value);
    followRendererSession('SIGNED_IN', 'returning');
    const rank = Promise.withResolvers<Awaited<ReturnType<typeof h.ranking>>>();
    const page = Promise.withResolvers<ReturnType<typeof h.page>>();
    h.ranking.mockImplementationOnce(() => rank.promise);
    h.api.market.mockImplementationOnce(() => page.promise);
    await open();
    await turn();
    expect(cards()).toEqual(['two', 'one']);
    await act(async () => {
      page.resolve(h.page(['one', 'two'], 0, false));
      rank.resolve({ data: [{ app_id: 'one', score: 20 }], error: null });
    });
    await expect.poll(cards).toEqual(['one', 'two']);
  });

  it('keeps a previous account’s ranking out of the next account’s first frame', async () => {
    followRendererSession('SIGNED_IN', 'first-account');
    h.ranking.mockResolvedValueOnce({ data: [{ app_id: 'two', score: 10 }], error: null });
    await open();
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    await expect.poll(cards).toEqual(['two', 'one']);
    await act(async () => root.render(null));
    followRendererSession('SIGNED_IN', 'other-account');
    const rank = Promise.withResolvers<Awaited<ReturnType<typeof h.ranking>>>();
    h.ranking.mockImplementationOnce(() => rank.promise);
    await open();
    await turn();
    expect(cards()).toEqual([]);
    await act(async () => rank.resolve({ data: [], error: null }));
    await expect.poll(cards).toEqual(['one', 'two']);
  });

  it('keeps the visible rows on a failed index change and replaces them on retry', async () => {
    await open();
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    await expect.poll(cards).toHaveLength(2);
    const drawn = cards();
    const unavailable = { ...h.page([], 0, false).data, errorKind: 'unreachable', error: 'offline' };
    h.api.market.mockResolvedValueOnce({ success: true, data: unavailable });
    await act(async () => { marketChanged(h.host.key, '2026-10-16T03:00:00.000Z'); });
    await expect.poll(() => h.api.market.mock.calls.length).toBe(2);
    await turn();
    expect(cards()).toEqual(drawn);
    expect(alert()).not.toBeNull();
    h.api.market.mockResolvedValueOnce(h.page(['replacement'], 0, false));
    await click(alert()!.querySelector('button')!);
    await expect.poll(cards).toEqual(['replacement']);
  });

  it('loading more asks only the next page; when it fails the rows drawn stay, the failure is said, and retry reads that page', async () => {
    // Scrolling to the foot asks for more: the sentinel is in view as soon as it is watched.
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() { this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    });
    h.api.market.mockImplementation(async ({ page, query }: { page: number; query: string }) =>
      query === '' ? h.page(['one', 'two'], 0, false) : page === 0 ? h.page(['a', 'b'], 0, true) : { success: false, error: 'boom' });
    await open();
    // The search reaches the market from its own tab (the page opens on Agents).
    await click(document.querySelector('[data-testid="apps-section-market"]')!);
    const input = document.querySelector('input[type="search"]') as HTMLInputElement;
    await act(async () => {
      // Call the DOM setter so React sees the change when the browser's input event arrives.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'x');
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
    });
    const searchedPages = () => h.api.market.mock.calls.filter(([args]) => args.query === 'x').map(([args]) => args.page);
    const timeout = 3_000; // Only in-process: the debounce is 250 ms and all reads are mocks.
    await expect.poll(searchedPages, { message: 'Search x must request pages 0 and 1', timeout }).toEqual([0, 1]);
    await expect.poll(() => !!alert(), { message: 'Page 1 failure must be shown', timeout }).toBe(true);
    await turn();
    expect(cards()).toEqual(['a', 'b']);
    expect(searchedPages()).toEqual([0, 1]);
    h.api.market.mockImplementation(async ({ page, query }: { page: number; query: string }) =>
      query === '' ? h.page(['one', 'two'], 0, false) : page === 0 ? h.page(['a', 'b'], 0, true) : h.page(['c', 'd'], 1, false));
    await click(alert()!.querySelector('button')!);
    await expect.poll(cards, { message: 'Retry must append the next page', timeout }).toEqual(['a', 'b', 'c', 'd']);
    expect(alert()).toBeNull();
    expect(searchedPages()).toEqual([0, 1, 1]);
  });

  it('reserves 100% on the App page for the last byte of the market package', async () => {
    const install = Promise.withResolvers<unknown>();
    h.api.installFromMarket.mockReturnValueOnce(install.promise);
    h.api.marketEntry.mockResolvedValueOnce({ success: true, data: h.item('one') } as never);
    await open();
    await act(async () => openAppsLocation({ tab: 'agents', detail: { page: 'market', extensionId: 'one' } }));
    const button = () => document.querySelector('[data-testid="app-product-action"]')!;
    await until('the product offers install', button, (node) => node !== null);
    await click(button());
    try {
      const progress = h.onEvent.mock.calls.find(([event]) => event === marketDownloadProgressChannel)![1];
      await act(async () => progress({ extensionId: 'one', version: '1.0.0', received: 1, total: 0 }));
      expect(button().textContent).not.toContain('%');
      for (const [received, percent] of [[290, 29], [995, 99], [1000, 100]] as const) {
        await act(async () => progress({ extensionId: 'one', version: '1.0.0', received, total: 1000 }));
        expect(button().textContent).toContain(`${percent}%`);
        expect(button().querySelector<HTMLElement>('.mk-ring')?.style.getPropertyValue('--p')).toBe(String(percent));
      }
    } finally {
      await act(async () => install.resolve({ success: true, data: { outcome: 'confirmed', id: 'one', installed: true } }));
    }
  });

  it('a permission taken back, refused, and its list unreadable again: the switch goes back to what was read before', async () => {
    await open();
    // Its settings page, a place on the Apps page (as the Installed sheet and App links open it).
    await act(async () => openAppsLocation({ tab: 'agents', detail: { page: 'manage', extensionId: 'notes' } }));
    const row = () => document.querySelector('[data-testid="app-permission-files:read"]');
    await until('its permission drawn', row, (node) => node !== null);
    expect(row()!.className).not.toContain('is-revoked');
    h.api.setPermissionGranted.mockResolvedValue({ success: false, error: 'refused' });
    h.api.revoked.mockResolvedValue({ success: false, error: 'host gone' } as never);
    await click(row()!.querySelector('button')!);
    await until('the refusal settled', () => h.api.revoked.mock.calls.length, (n) => n >= 2);
    await turn();
    expect(row()!.className).not.toContain('is-revoked');
  });
});
