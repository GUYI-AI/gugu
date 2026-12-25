import { beforeEach, describe, expect, it, vi } from 'vitest';

// One pass of App auto-update: what is put in, what waits for the person (more permissions), what waits for its page to
// close — and that closing that page runs the pass again (owner 11-30, the market dot gone).
const h = vi.hoisted(() => ({
  installed: [{ id: 'kanban', version: '1.0.0' }, { id: 'radar', version: '0.3.0' }],
  open: new Set<string>(),
  asks: new Set<string>(),
  installs: [] as string[],
  emitted: [] as unknown[],
  used: null as ((appId: string) => void) | null,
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
vi.mock('./app-programs', () => ({ onAppProgramUse: (listener: (appId: string) => void) => { h.used = listener; return () => undefined; } }));

const offered: Record<string, string> = { kanban: '2.1.0', radar: '0.4.0' };
type Refreshed = { outcome: 'changed' | 'unchanged'; fetchedAt: string };
const refreshedListeners = new Set<(refreshed: Refreshed) => void>();
const market = {
  /** What the site lists once the index in hand goes stale: `freshen` takes it in and says changed. */
  site: null as Record<string, string> | null,
  freshens: 0,
  refresh: async (): Promise<Refreshed> => ({ outcome: 'unchanged', fetchedAt: '2026-12-12T00:00:00.000Z' }),
  freshen: () => {
    market.freshens += 1;
    if (!market.site) return;
    Object.assign(offered, market.site);
    market.site = null;
    for (const listener of refreshedListeners) listener({ outcome: 'changed', fetchedAt: '2026-12-12T00:01:00.000Z' });
  },
  onRefreshed: (listener: (refreshed: Refreshed) => void) => {
    refreshedListeners.add(listener);
    return () => void refreshedListeners.delete(listener);
  },
  updatesFor: async (installed: { id: string; version: string }[]) => ({
    checkedAt: '2026-11-30T00:00:00.000Z',
    updates: Object.fromEntries(installed.filter(({ id, version }) => offered[id] !== version).map(({ id }) => [id, { version: offered[id] }])),
    yanked: {},
    deprecated: {},
  }),
  entry: async (id: string) => ({ version: offered[id], manifest: { id, version: offered[id] } }),
};
vi.mock('./market-catalog-root', () => ({ cloudAppMarket: () => market }));

const { autoUpdateApps, autoUpdateAppsOnce, autoUpdateAtBoot, pageClosed } = await import('./auto-update-apps');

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

  it.each(['window_absent', 'account_not_shown'])('updates a background account with no visible page (%s)', async (code) => {
    const { setAppWindowCall } = await import('./app-window-link');
    setAppWindowCall(async () => { throw Object.assign(new Error('not visible'), { code }); });
    try {
      const pass = await autoUpdateAppsOnce();
      expect(pass.updated.map(({ id }) => id)).toEqual(['kanban', 'radar']);
    } finally { setAppWindowCall(null); }
  });

  it('waits once for the last page in the desktop window before updating from the account', async () => {
    const { setAppWindowCall } = await import('./app-window-link');
    let open = true;
    const lastPage = Promise.withResolvers<void>();
    const waits: string[] = [];
    setAppWindowCall(async (request) => {
      if (request.kind === 'isOpen') return open && request.appId === 'kanban';
      if (request.kind !== 'untilClosed') throw new Error(request.kind);
      waits.push(request.appId);
      await lastPage.promise;
    });
    try {
      await autoUpdateApps();
      await autoUpdateApps();
      expect(h.installs).toEqual(['radar@0.4.0']);
      expect(waits).toEqual(['kanban']);
      open = false;
      lastPage.resolve();
      await vi.waitFor(() => expect(h.installs).toEqual(['radar@0.4.0', 'kanban@2.1.0']));
    } finally {
      setAppWindowCall(null);
    }
  });

  it('a page closing for an App that waits for nothing runs no pass', async () => {
    h.installed = [];
    pageClosed('radar');
    await autoUpdateApps();
    expect(h.emitted).toEqual([]);
  });
});

// 12-12: an App nobody opens the App page for — only an agent calls its tools — still comes up to the market's version.
describe('autoUpdateAtBoot', () => {
  it('an agent using an App asks the market (stale index → one request); a new version goes in', async () => {
    h.installed = [{ id: 'kanban', version: '2.1.0' }, { id: 'radar', version: '0.4.0' }];
    h.installs.length = 0;
    autoUpdateAtBoot(true);
    await vi.waitFor(() => expect(h.used).not.toBeNull());
    await autoUpdateApps();
    expect(h.installs).toEqual([]);

    market.site = { kanban: '3.0.0' };
    h.used!('kanban');
    expect(market.freshens).toBe(1);
    await vi.waitFor(() => expect(h.installs).toEqual(['kanban@3.0.0']));
  });
});
