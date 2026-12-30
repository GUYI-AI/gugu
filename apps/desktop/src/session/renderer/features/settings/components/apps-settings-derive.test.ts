import { afterEach, describe, expect, it, vi } from 'vitest';

// The values ExtensionsSettingsCard derives without React in between (apps-settings-derive.ts), pinned as they are.
const h = vi.hoisted(() => ({
  devices: [] as { device_id: string; is_current_device: boolean }[],
  read: 0,
}));
vi.mock('@/store/devicesCache', () => ({
  readCachedDevices: () => {
    h.read += 1;
    return h.devices;
  },
}));

const {
  MARKET_REOPEN_MIN_MS, takenBack, marketStaleTime, appDetailId, installedPlaceOf, visibleMarketLocation, marketScopeLocation, marketSearchArgs, shelfStateOf, subjectIn,
  appDetailOf, canLoadMoreOf, detailIdOf, isOnRail, noticeOf, lifecycleFor, appResourceOf, installedRowsOf, appShelfOf,
  marketRowsOf, searchPlaceholderOf, pendingPermissionsIn, productSubjectOf, isInMarket,
} = await import('./apps-settings-derive');

const manifest = (id: string, name = id, version = '1.0.0') => ({ id, name, version, contributes: { tabs: [] } }) as never as { id: string; name: string; version: string };
const row = (id: string, version = '1.0.0') => ({
  manifest: manifest(id, `App ${id}`, version),
  ref: { extensionId: id, version },
  cloud: { version, compat: null },
}) as never as { manifest: { id: string; version: string }; ref: { extensionId: string; version: string }; cloud: { version: string } };
const ready = (items: ReturnType<typeof row>[], extra: Record<string, unknown> = {}) =>
  ({ status: 'ready', query: '', loadingMore: false, hasMore: false, items, invalid: [], total: items.length, page: 0, ...extra }) as never;
const updates = (summary: Record<string, unknown> = {}) =>
  ({ checkedAt: '2026-10-16T00:00:00.000Z', updates: {}, yanked: {}, deprecated: {}, ...summary }) as never;
const translate = ((key: string) => `t:${key}`) as never;
const remote = { deviceId: 'studio', deviceLabel: 'Studio', online: true, lastSeenAt: null };

afterEach(() => {
  vi.useRealTimers();
  h.devices = [];
  h.read = 0;
});

describe('top-level helpers', () => {
  it('reads the market again on reopen at most once a minute', () => {
    expect(MARKET_REOPEN_MIN_MS).toBe(60_000);
  });

  it('takenBack: the App\'s revoked list, none when the read does not name it', () => {
    expect(takenBack({ notes: ['files:read'] }, 'notes')).toEqual(['files:read']);
    expect(takenBack({ notes: ['files:read'] }, 'other')).toEqual([]);
  });

  it('marketStaleTime: only the time today, the date with it on another day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 16, 15, 0));
    const today = new Date(2026, 9, 16, 9, 5);
    const earlier = new Date(2026, 9, 14, 9, 5);
    const todayText = marketStaleTime(today.toISOString(), 'en-US');
    const earlierText = marketStaleTime(earlier.toISOString(), 'en-US');
    expect(todayText).toBe(new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit' }).format(today));
    expect(todayText).not.toContain('/');
    expect(earlierText).toBe(new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(earlier));
    expect(earlierText).toContain('10/14');
  });

  it('appDetailId: the market page\'s subject id, the settings page\'s extension id', () => {
    expect(appDetailId({ page: 'market', subject: { manifest: manifest('notes') } } as never)).toBe('notes');
    expect(appDetailId({ page: 'manage', extensionId: 'tasks' })).toBe('tasks');
  });
});

describe('where the page is', () => {
  it('leaves the agent market usable when a saved cloud tab loses its last offer', () => {
    const place = { tab: 'computer' as const, deviceId: 'studio', installed: { deviceId: 'studio' }, scroll: 80 };
    expect(visibleMarketLocation(place, true)).toBe(place);
    const market = visibleMarketLocation(place, false);
    expect(market).toEqual({ tab: 'agents', deviceId: 'studio' });
    expect(installedPlaceOf(market)).toBeUndefined();
    const other = { ...place, tab: 'agents' as const };
    expect(visibleMarketLocation(other, false)).toBe(other);
  });

  it('opens Installed from the visible market after delisting, then goes back to that market', () => {
    const saved = { tab: 'computer' as const, deviceId: 'studio', scroll: 80, installed: { deviceId: 'old' } };
    const list = marketScopeLocation(saved, false, { deviceId: 'studio' });
    expect(list.tab).toBe('agents');
    expect(installedPlaceOf(visibleMarketLocation(list, false))).toEqual({ deviceId: 'studio' });
    const market = marketScopeLocation(list, false, undefined);
    expect(market).toEqual({ tab: 'agents', deviceId: 'studio' });
    expect(visibleMarketLocation(market, true)).toBe(market);
  });

  it('installedPlaceOf: the Installed page itself, else the device list behind a settings page', () => {
    const installed = { deviceId: 'studio', query: 'no' };
    expect(installedPlaceOf({ tab: 'market', installed, detail: { page: 'manage', extensionId: 'a' } })).toBe(installed);
    expect(installedPlaceOf({ tab: 'market', deviceId: 'studio', detail: { page: 'manage', extensionId: 'a' } })).toEqual({ deviceId: 'studio' });
    expect(installedPlaceOf({ tab: 'market', detail: { page: 'manage', extensionId: 'a' } })).toEqual({ deviceId: undefined });
    expect(installedPlaceOf({ tab: 'market', deviceId: 'studio', detail: { page: 'market', extensionId: 'a' } })).toBeUndefined();
    expect(installedPlaceOf({ tab: 'market', detail: { extensionId: 'a' } })).toBeUndefined();
    expect(installedPlaceOf({ tab: 'agents' })).toBeUndefined();
  });

  it('appDetailOf: a settings page as is, a market page once its subject is known', () => {
    const subject = { manifest: manifest('notes') } as never;
    expect(appDetailOf({ page: 'manage', extensionId: 'notes', fromApp: true }, subject)).toEqual({ page: 'manage', extensionId: 'notes', fromApp: true });
    expect(appDetailOf({ page: 'manage', extensionId: 'notes' }, undefined)).toEqual({ page: 'manage', extensionId: 'notes', fromApp: undefined });
    expect(appDetailOf({ page: 'market', extensionId: 'notes' }, subject)).toEqual({ page: 'market', subject });
    expect(appDetailOf({ page: 'market', extensionId: 'notes' }, undefined)).toBeNull();
    expect(appDetailOf({ extensionId: 'notes' }, subject)).toEqual({ page: 'market', subject });
    expect(appDetailOf(undefined, undefined)).toBeNull();
  });

  it('detailIdOf: page and id, null on the list', () => {
    expect(detailIdOf(null)).toBeNull();
    expect(detailIdOf({ page: 'manage', extensionId: 'notes' })).toBe('manage:notes');
    expect(detailIdOf({ page: 'market', subject: { manifest: manifest('tasks') } } as never)).toBe('market:tasks');
  });

  it('searchPlaceholderOf: agents, connectors, skills, and Apps for the rest', () => {
    expect(searchPlaceholderOf('agents', translate)).toBe('t:apps.searchAgents');
    expect(searchPlaceholderOf('connectors', translate)).toBe('t:apps.searchConnectors');
    expect(searchPlaceholderOf('market', translate)).toBe('t:apps.searchApps');
    expect(searchPlaceholderOf('skills', translate)).toBe('t:apps.searchSkills');
  });
});

describe('the market shelf', () => {
  const unread = { state: 'unknown' } as const;
  const failed = { state: 'error', error: new Error('offline') } as const;
  const value = (read: unknown) => ({ state: 'value', value: read, stale: false, error: null }) as never;
  const full = { items: [row('a')], invalid: [], total: 1, page: 0, hasMore: true, fetchedAt: '2026-10-16T01:00:00.000Z' } as never as
    NonNullable<Parameters<typeof shelfStateOf>[1]>;
  const found = (ids: string[], hasMore: boolean) => ({ items: ids.map((id) => row(id)), invalid: [], total: 4, page: 0, hasMore });

  it('marketSearchArgs: no search offline, inventory-only or without a query', () => {
    expect(marketSearchArgs(true, false, 'notes', 'local', 1)).toBeNull();
    expect(marketSearchArgs(false, true, 'notes', 'local', 1)).toBeNull();
    expect(marketSearchArgs(false, false, '', 'local', 1)).toBeNull();
    expect(marketSearchArgs(false, false, 'notes', 'remote:x', 2)).toEqual(['remote:x', 'notes', 2]);
  });

  it('shelfStateOf without a query: the full shelf once the ranking settled, with nothing more to load', () => {
    expect(shelfStateOf('', full, 'value', 'value', unread, unread)).toEqual({ ...full, status: 'ready', query: '', hasMore: false, loadingMore: false });
    expect(shelfStateOf('', full, 'value', 'error', unread, unread)).toMatchObject({ status: 'ready' });
    expect(shelfStateOf('', full, 'value', 'unknown', unread, unread)).toEqual({ status: 'loading' });
    expect(shelfStateOf('', full, 'error', 'unknown', unread, unread)).toEqual({ status: 'error' });
    expect(shelfStateOf('', null, 'error', 'value', unread, unread)).toEqual({ status: 'error' });
    expect(shelfStateOf('', null, 'unknown', 'value', unread, unread)).toEqual({ status: 'loading' });
  });

  it('shelfStateOf with a query: the pages read, the previous ones while the next is on its way', () => {
    const two = found(['a', 'b'], true);
    const one = found(['a'], true);
    expect(shelfStateOf('no', full, 'value', 'value', value(two), value(one))).toEqual({ ...two, status: 'ready', query: 'no', loadingMore: false });
    expect(shelfStateOf('no', full, 'value', 'value', unread, value(one))).toEqual({ ...one, status: 'ready', query: 'no', loadingMore: true });
    expect(shelfStateOf('no', full, 'value', 'value', failed, value(one))).toEqual({ ...one, status: 'ready', query: 'no', loadingMore: false });
    expect(shelfStateOf('no', full, 'value', 'value', failed, unread)).toEqual({ status: 'error' });
    expect(shelfStateOf('no', full, 'value', 'value', unread, unread)).toEqual({ status: 'loading' });
  });

  it('canLoadMoreOf: a ready shelf with more, not already loading, and no failure said', () => {
    expect(canLoadMoreOf(ready([], { hasMore: true }), null)).toBe(true);
    expect(canLoadMoreOf(ready([], { hasMore: false }), null)).toBe(false);
    expect(canLoadMoreOf(ready([], { hasMore: true, loadingMore: true }), null)).toBe(false);
    expect(canLoadMoreOf(ready([], { hasMore: true }), new Error('offline'))).toBe(false);
    expect(canLoadMoreOf({ status: 'loading' }, null)).toBe(false);
  });

  it('extensionShelfOf: loading while the pages in hand are for another query', () => {
    const shelf = ready([row('a')], { query: 'no' });
    expect(appShelfOf(shelf, 'not')).toEqual({ status: 'loading' });
    expect(appShelfOf(shelf, 'no')).toBe(shelf);
    const loading = { status: 'loading' } as const;
    expect(appShelfOf(loading, 'no')).toBe(loading);
  });

  it('marketRowsOf: the items read, none before the shelf is ready', () => {
    const items = [row('a'), row('b')];
    expect(marketRowsOf(ready(items))).toBe(items);
    expect(marketRowsOf({ status: 'error' })).toEqual([]);
  });

  it('subjectIn: the listed row first, else the subject read by id', () => {
    const listed = row('a', '2.0.0');
    const kept = { manifest: manifest('b'), cloud: {}, installRef: { extensionId: 'b', version: '1.0.0' } } as never;
    expect(subjectIn(ready([listed]), { a: kept }, 'a')).toEqual({ manifest: listed.manifest, cloud: listed.cloud, installRef: listed.ref });
    expect(subjectIn(ready([listed]), { b: kept }, 'b')).toBe(kept);
    expect(subjectIn({ status: 'loading' }, { a: kept }, 'a')).toBe(kept);
    expect(subjectIn(ready([listed]), {}, 'c')).toBeUndefined();
  });

  it('productSubjectOf: the newer listed version when the list has it, else the page\'s own subject', () => {
    const subject = { manifest: manifest('a'), cloud: {}, installRef: { extensionId: 'a', version: '1.0.0' } };
    const detail = { page: 'market', subject } as never;
    const newer = row('a', '2.0.0');
    expect(productSubjectOf([row('b'), newer] as never, detail)).toEqual({ manifest: newer.manifest, cloud: newer.cloud, installRef: newer.ref });
    expect(productSubjectOf([row('b')] as never, detail)).toBe(subject);
  });
});

describe('an installed App', () => {
  const apps = (over: Partial<Record<'enabled' | 'preinstalled' | 'withPage', string[]>> & { origins?: Record<string, string> } = {}) => ({
    origins: over.origins ?? {},
    isEnabled: (id: string) => (over.enabled ?? []).includes(id),
    isPreinstalled: (id: string) => (over.preinstalled ?? []).includes(id),
    mainTabOf: (id: string) => ((over.withPage ?? []).includes(id) ? { kind: `app:${id}` } : null),
  }) as never;

  it('isOnRail: this machine\'s own Apps that are on, not built in, with a page', () => {
    const notes = manifest('notes') as never;
    expect(isOnRail(null, apps({ enabled: ['notes'], withPage: ['notes'] }), notes)).toBe(true);
    expect(isOnRail(remote, apps({ enabled: ['notes'], withPage: ['notes'] }), notes)).toBe(false);
    expect(isOnRail(null, null, notes)).toBe(false);
    expect(isOnRail(null, apps({ withPage: ['notes'] }), notes)).toBe(false);
    expect(isOnRail(null, apps({ enabled: ['notes'], preinstalled: ['notes'], withPage: ['notes'] }), notes)).toBe(false);
    expect(isOnRail(null, apps({ enabled: ['notes'] }), notes)).toBe(false);
  });

  it('noticeOf: withdrawn, then deprecated, behind upstream, a newer version, gone', () => {
    const notes = manifest('notes', 'notes', '1.2.0') as never;
    const all = {
      yanked: { notes: { reason: 'broken', installable: '1.1.0' } },
      deprecated: { notes: { note: 'use tasks', replacedBy: 'tasks' } },
      forkBehind: { notes: { upstream: 'org/notes', behind: 3, commit: 'abc' } },
      updates: { notes: { version: '1.3.0', releaseNotes: 'faster' } },
      gone: ['notes'],
    };
    expect(noticeOf(null, notes, 'en-US')).toBeUndefined();
    expect(noticeOf(updates(all), notes, 'en-US')).toEqual({ kind: 'yanked', reason: 'broken', installable: '1.1.0' });
    expect(noticeOf(updates({ ...all, yanked: {} }), notes, 'en-US')).toEqual({ kind: 'deprecated', note: 'use tasks', replacedBy: 'tasks' });
    expect(noticeOf(updates({ ...all, yanked: {}, deprecated: {} }), notes, 'en-US')).toEqual({ kind: 'forkBehind', upstream: 'org/notes', behind: 3, commit: 'abc' });
    expect(noticeOf(updates({ updates: all.updates, gone: ['notes'] }), notes, 'en-US')).toEqual({ kind: 'update', version: '1.3.0', releaseNotes: 'faster' });
    expect(noticeOf(updates({ updates: { notes: { version: '1.2.0', releaseNotes: '' } }, gone: ['notes'] }), notes, 'en-US')).toEqual({ kind: 'gone' });
    expect(noticeOf(updates({ updates: { notes: { version: '1.0.0', releaseNotes: '' } } }), notes, 'en-US')).toBeUndefined();
    expect(noticeOf(updates(), notes, 'en-US')).toBeUndefined();
    // The market's notes in the reader's language (zh → zh-CN), else the default-language string.
    const localized = updates({ updates: { notes: { version: '1.3.0', releaseNotes: 'faster', releaseNotesLocalized: { en: 'faster', 'zh-CN': '更快' } } } });
    expect(noticeOf(localized, notes, 'zh')).toEqual({ kind: 'update', version: '1.3.0', releaseNotes: '更快' });
    expect(noticeOf(localized, notes, 'ja-JP')).toEqual({ kind: 'update', version: '1.3.0', releaseNotes: 'faster' });
  });

  it('lifecycleFor: nothing before the inventory is read; get, enable, update, open, or only installed', () => {
    const notes = manifest('notes', 'notes', '1.0.0');
    const installedById = new Map([['notes', notes]]) as never;
    const onRail = vi.fn(() => true);
    const base = { apps: apps({ enabled: ['notes'] }), installedById, updates: updates(), onRail, translate };
    expect(lifecycleFor({ ...base, apps: null }, 'notes')).toBeNull();
    expect(lifecycleFor({ ...base, installedById: null }, 'notes')).toBeNull();
    expect(lifecycleFor(base, 'other')).toBeNull();
    expect(lifecycleFor(base, 'other', row('other') as never)).toEqual({ kind: 'get' });
    expect(lifecycleFor({ ...base, apps: apps() }, 'notes')).toEqual({ kind: 'enable' });
    expect(lifecycleFor({ ...base, updates: updates({ updates: { notes: { version: '1.1.0', releaseNotes: '' } } }) }, 'notes')).toEqual({ kind: 'update', version: '1.1.0' });
    expect(lifecycleFor(base, 'notes', row('notes', '1.2.0') as never)).toEqual({ kind: 'update', version: '1.2.0' });
    expect(lifecycleFor(base, 'notes')).toEqual({ kind: 'open' });
    expect(onRail).toHaveBeenLastCalledWith(notes);
    expect(lifecycleFor({ ...base, onRail: () => false }, 'notes')).toEqual({ kind: 'word', text: 't:apps.installedMark' });
  });

  it('lifecycleFor: a fork takes neither the market\'s update nor its listed version', () => {
    const notes = manifest('notes', 'notes', '1.0.0');
    const fork = {
      apps: apps({ enabled: ['notes'], origins: { notes: 'fork' } }),
      installedById: new Map([['notes', notes]]) as never,
      updates: updates({ updates: { notes: { version: '1.1.0', releaseNotes: '' } } }),
      onRail: () => true,
      translate,
    };
    expect(lifecycleFor(fork, 'notes', row('notes', '1.2.0') as never)).toEqual({ kind: 'open' });
  });

  it('appResourceOf: the App\'s detail page on the machine looked at, behind its upstream as a fact', () => {
    h.devices = [{ device_id: 'other', is_current_device: false }, { device_id: 'this-mac', is_current_device: true }];
    expect(appResourceOf(remote, updates(), 'notes')).toEqual({ kind: 'app', target: { kind: 'app-detail', extensionId: 'notes', deviceId: 'studio' }, facts: [] });
    expect(h.read).toBe(0);
    expect(appResourceOf(null, null, 'notes')).toEqual({ kind: 'app', target: { kind: 'app-detail', extensionId: 'notes', deviceId: 'this-mac' }, facts: [] });
    expect(h.read).toBe(1);
    const behind = updates({ forkBehind: { notes: { upstream: 'org/notes', behind: 1, commit: 'abc' } } });
    expect(appResourceOf(null, behind, 'notes').facts).toEqual(['behind']);
    h.devices = [{ device_id: 'other', is_current_device: false }];
    expect(appResourceOf(null, null, 'notes').target.deviceId).toBeUndefined();
  });

  it('installedRowsOf: the matching Apps by name, a new list', () => {
    const manifests = [manifest('c', 'Notes'), manifest('a', 'Calendar'), manifest('b', 'Mail')];
    const inventory = { manifests, isPreinstalled: () => false } as never;
    expect(installedRowsOf(null, '')).toEqual([]);
    expect(installedRowsOf(inventory, '').map((entry) => entry.name)).toEqual(['Calendar', 'Mail', 'Notes']);
    expect(installedRowsOf(inventory, 'mail').map((entry) => entry.id)).toEqual(['b']);
    expect(installedRowsOf(inventory, 'zzz')).toEqual([]);
    expect(manifests.map((entry) => entry.id)).toEqual(['c', 'a', 'b']);
  });

  it('installedRowsOf filters by origin before search and keeps ordinary Apps with updates', () => {
    const manifests = [manifest('workspace', 'Files'), manifest('local', 'Files'), manifest('notes', 'Notes')];
    const inventory = { manifests, isPreinstalled: (id: string) => id === 'workspace' } as never;
    const rows = installedRowsOf(inventory, '');
    expect(rows.map(({ id }) => id)).toEqual(['local', 'notes']);
    expect(installedRowsOf(inventory, 'Files').map(({ id }) => id)).toEqual(['local']);
    expect(noticeOf(updates({ updates: { notes: { version: '1.1.0', releaseNotes: '' } } }), rows[1], 'en-US'))
      .toMatchObject({ kind: 'update', version: '1.1.0' });
    expect(manifests.map(({ id }) => id)).toEqual(['workspace', 'local', 'notes']);
  });

  it('pendingPermissionsIn: this App\'s switches in flight, by permission', () => {
    const pending = { 'notes\u0000files:read': true, 'notes\u0000network': true, 'notes2\u0000files:read': true } as const;
    expect(pendingPermissionsIn(pending, 'notes')).toEqual(['files:read', 'network']);
    expect(pendingPermissionsIn(pending, 'notes2')).toEqual(['files:read']);
    expect(pendingPermissionsIn(pending, 'tasks')).toEqual([]);
  });

  it('isInMarket: a market or fork App the market has not said is gone', () => {
    expect(isInMarket('market', null, 'notes')).toBe(true);
    expect(isInMarket('fork', updates({ gone: [] }), 'notes')).toBe(true);
    expect(isInMarket('market', updates({ gone: ['notes'] }), 'notes')).toBe(false);
    expect(isInMarket('market', updates(), 'notes')).toBe(true);
    expect(isInMarket('folder', null, 'notes')).toBe(false);
    expect(isInMarket('preinstalled', null, 'notes')).toBe(false);
    expect(isInMarket(undefined, null, 'notes')).toBe(false);
  });
});
