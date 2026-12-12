import { beforeEach, describe, expect, it, vi } from 'vitest';

// One pass of App auto-update: what is put in, what waits for the person (more permissions), what waits for its page to
// close — and that closing that page runs the pass again (owner 11-30, the market dot gone).
const h = vi.hoisted(() => ({
  installed: [{ id: 'kanban', version: '1.0.0' }, { id: 'radar', version: '0.3.0' }],
  open: new Set<string>(),
  asks: new Set<string>(),
  installs: [] as string[],
  emitted: [] as unknown[],
}));

vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: (_channel: unknown, data: unknown) => h.emitted.push(data) } }));
vi.mock('./apps-root', () => ({
  appsService: () => ({
    origins: () => Object.fromEntries(h.installed.map(({ id }) => [id, 'market'])),
    autoUpdateOffIds: () => [],
    list: () => ({ extensions: h.installed.map(({ id, version }) => ({ manifest: { id, version } })), invalid: [] }),
    olderInterface: () => null,
    isEnabled: () => true,
  }),
}));
vi.mock('./install-plan', () => ({ installPlan: (_service: unknown, manifest: { id: string }) => ({ asks: h.asks.has(manifest.id) }) }));
vi.mock('./app-market-install', () => ({
  installAppFromMarket: async ({ ref, consent }: { ref: { extensionId: string; version: string }; consent: { kind: string } }) => {
    if (consent.kind === 'return') return { outcome: 'ask', asks: false, ask: { manifestDigest: 'd' } };
    h.installs.push(`${ref.extensionId}@${ref.version}`);
    const app = h.installed.find(({ id }) => id === ref.extensionId)!;
    app.version = ref.version;
    return { installed: true };
  },
}));
vi.mock('./app-bridge', () => ({ hasOpenPage: (id: string) => h.open.has(id), onLastPageClosed: () => undefined }));

const offered: Record<string, string> = { kanban: '2.1.0', radar: '0.4.0' };
const market = {
  refreshes: 0,
  refresh: async () => {
    market.refreshes += 1;
    return { outcome: 'unchanged' as const, fetchedAt: '2026-11-30T00:00:00.000Z' };
  },
  onRefreshed: () => () => undefined,
  updatesFor: async (installed: { id: string; version: string }[]) => ({
    checkedAt: '2026-11-30T00:00:00.000Z',
    updates: Object.fromEntries(installed.filter(({ id, version }) => offered[id] !== version).map(({ id }) => [id, { version: offered[id] }])),
    yanked: {},
    deprecated: {},
  }),
  entry: async (id: string) => ({ version: offered[id], manifest: { id, version: offered[id] } }),
};
vi.mock('./market-catalog-root', () => ({ cloudAppMarket: () => market }));

const { autoUpdateApps, autoUpdateAppsOnce, autoUpdateAtBoot, MARKET_REFRESH_MS, pageClosed } = await import('./auto-update-apps');

describe('autoUpdateAppsOnce', () => {
  beforeEach(() => {
    h.installed = [{ id: 'kanban', version: '1.0.0' }, { id: 'radar', version: '0.3.0' }];
    h.open.clear();
    h.asks.clear();
    h.installs.length = 0;
    h.emitted.length = 0;
  });

  it('puts in each newer version and says which', async () => {
    const pass = await autoUpdateAppsOnce({ market: market as never });
    expect(h.installs).toEqual(['kanban@2.1.0', 'radar@0.4.0']);
    expect(pass).toEqual({ updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }, { id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
  });

  it('a version asking for more stays out and is told as waiting for the person', async () => {
    h.asks.add('kanban');
    const pass = await autoUpdateAppsOnce({ market: market as never });
    expect(h.installs).toEqual(['radar@0.4.0']);
    expect(pass.asks).toEqual([{ id: 'kanban', from: '1.0.0', version: '2.1.0' }]);
  });

  it('an App with a page open is not changed under it; its last page closing runs the pass', async () => {
    h.open.add('kanban');
    await autoUpdateApps();
    expect(h.installs).toEqual(['radar@0.4.0']);
    expect(h.emitted).toEqual([{ updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] }]);

    h.open.delete('kanban');
    pageClosed('kanban');
    await vi.waitFor(() => expect(h.installs).toEqual(['radar@0.4.0', 'kanban@2.1.0']));
    await vi.waitFor(() => expect(h.emitted.at(-1)).toEqual({ updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [] }));
  });

  it('a page closing for an App that waits for nothing runs no pass', async () => {
    h.installed = [];
    pageClosed('radar');
    await autoUpdateApps();
    expect(h.emitted).toEqual([]);
  });
});

// A version listed in the public index reaches a running host within MARKET_REFRESH_MS, with no window open to ask for it.
describe('autoUpdateAtBoot', () => {
  it('fetches the index at start and again every MARKET_REFRESH_MS', async () => {
    vi.useFakeTimers();
    try {
      market.refreshes = 0;
      autoUpdateAtBoot(true);
      await vi.waitFor(() => expect(market.refreshes).toBe(1));
      await vi.advanceTimersByTimeAsync(MARKET_REFRESH_MS);
      expect(market.refreshes).toBe(2);
      await vi.advanceTimersByTimeAsync(MARKET_REFRESH_MS);
      expect(market.refreshes).toBe(3);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
