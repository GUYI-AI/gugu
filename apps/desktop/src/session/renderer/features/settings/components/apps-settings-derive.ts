/**
 * Values ExtensionsSettingsCard derives from its props, readings and state without React in between, as plain functions
 * so a node test can pin them.
 */
import type { Reading } from '@/lib/replica';
import { readCachedDevices } from '@/store/devicesCache';
import type { AppsLocation, AppsTab } from '@renderer/features/apps/apps-location';
import type { InstalledApps } from '@renderer/features/apps/installed-apps';
import type { MarketShelfFull } from '@renderer/features/apps/market-replicas';
import { appLifecycle } from '@renderer/features/apps/panel/app-lifecycle';
import type { AppLifecycle } from '@renderer/features/apps/panel/app-lifecycle-button';
import type { AppDetailSubject } from '@renderer/features/apps/panel/app-product-page';
import type { DesktopMarketShelf } from '@renderer/features/apps/panel/desktop-app-market';
import type { InstalledRowNotice } from '@renderer/features/apps/panel/installed-app-row';
import type { LibraryRemoteDevice } from '@renderer/features/library/library-host';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';
import { localizedReleaseNotes, matchesAppQuery } from '@shared/extensions/catalog';
import type { MarketListItem, MarketUpdatesSummary } from '@shared/extensions/market';
import { compareExtensionVersions, type ExtensionManifest } from '@shared/extensions/manifest';
import type { AppOrigin } from '@shared/extensions/upgrade';

/**
 * The shelf, as this screen has read it so far. 一页一页取(#5410):`items` 是已经取到的
 * 那几页拼起来的,`total` 是服务端说的总数,`hasMore` 决定底部要不要再取;换搜索词从第 0 页重来。
 */
export type ShelfState = DesktopMarketShelf | { status: 'loading' | 'error' };

/**
 * 常驻的 App 页(apps-views `retained`)切走再回来不重挂,所以「打开这一页」= 每次重新看见。两次之间至少隔这么久:目录自己
 * `max-age=60`,隔不到一分钟再取,Chromium 的 HTTP 缓存答的还是同一份。
 */
export { MARKET_INDEX_MAX_AGE_MS as MARKET_REOPEN_MIN_MS } from '@shared/extensions/market-snapshot';

/** The permissions taken back from one App, in a list read (an App it names none for has none taken back). */
export function takenBack(byApp: Record<string, string[]>, appId: string): string[] {
  return byApp[appId] ?? [];
}

/** 「上次更新于」的那个时刻:今天的只写几点几分,不是今天的带上日期。 */
export function marketStaleTime(iso: string, locale: string): string {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return new Intl.DateTimeFormat(
    locale,
    today ? { hour: '2-digit', minute: '2-digit' } : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }
  ).format(at);
}


/** Which page of an App is open, and the one the back button returns to. */
export type MarketSubject = Omit<AppDetailSubject, 'installedVersion'>;
/** The App page drawn, from the location's `detail` once settled (use-app-detail-request). */
export type AppDetail =
  | { page: 'market'; subject: MarketSubject }
  | { page: 'manage'; extensionId: string; fromApp?: boolean };

export const appDetailId = (detail: AppDetail) => (detail.page === 'market' ? detail.subject.manifest.id : detail.extensionId);

// The parent omits InstalledManager on the cloud tab. If the last offer disappears,
// show the agent market, without the installed place carried from an earlier tab.
export function visibleMarketLocation(location: AppsLocation, computersTab: boolean): AppsLocation {
  return location.tab === 'computer' && !computersTab ? { tab: 'agents', deviceId: location.deviceId } : location;
}

// The remembered tab can still be the unavailable computer page. Commit the visible place on the first interaction.
export function marketScopeLocation(here: AppsLocation, computersTab: boolean, installed: AppsLocation['installed']): AppsLocation {
  return { ...visibleMarketLocation(here, computersTab), detail: undefined, installed };
}

/** The Installed page the location shows: its own, or the device's list behind an App's settings page. */
export function installedPlaceOf(location: AppsLocation) {
  return location.installed ?? (location.detail?.page === 'manage' ? { deviceId: location.deviceId } : undefined);
}

/** The market search to read: none offline, in the inventory-only view, or with no query. */
export function marketSearchArgs(
  machineOffline: boolean,
  inventoryOnly: boolean,
  debouncedQuery: string,
  hostKey: string,
  pages: number
): [string, string, number] | null {
  return machineOffline || inventoryOnly || debouncedQuery === '' ? null : [hostKey, debouncedQuery, pages];
}

/** The shelf drawn: the full shelf (with the install ranking settled) with no query, else the search's pages read so far. */
export function shelfStateOf(
  debouncedQuery: string,
  fullShelf: MarketShelfFull | null,
  shelfReadingState: Reading<unknown>['state'],
  rankingReadingState: Reading<unknown>['state'],
  searchReading: Reading<Omit<MarketShelfFull, 'fetchedAt'>>,
  searchBefore: Reading<Omit<MarketShelfFull, 'fetchedAt'>>
): ShelfState {
  if (debouncedQuery === '') {
    if (fullShelf && rankingReadingState !== 'unknown') return { ...fullShelf, status: 'ready', query: '', hasMore: false, loadingMore: false };
    return shelfReadingState === 'error' ? { status: 'error' } : { status: 'loading' };
  }
  const read = searchReading.state === 'value' ? { found: searchReading.value, loadingMore: false }
    : searchBefore.state === 'value' ? { found: searchBefore.value, loadingMore: searchReading.state === 'unknown' } : null;
  if (!read) return searchReading.state === 'error' ? { status: 'error' } : { status: 'loading' };
  return { ...read.found, status: 'ready', query: debouncedQuery, loadingMore: read.loadingMore };
}

/** The market page subject for an App: its row in the list read so far, else the one read for it by id. */
export function subjectIn(shelf: ShelfState, subjects: Record<string, MarketSubject>, appId: string): MarketSubject | undefined {
  const listed = shelf.status === 'ready' ? shelf.items.find((row) => row.manifest.id === appId) : undefined;
  return listed ? { manifest: listed.manifest, cloud: listed.cloud, installRef: listed.ref } : subjects[appId];
}

/** The App page the location's `detail` draws: its settings, or its market page once its subject is known. */
export function appDetailOf(page: AppsLocation['detail'], marketSubject: MarketSubject | undefined): AppDetail | null {
  return page?.page === 'manage' ? { page: 'manage', extensionId: page.extensionId, fromApp: page.fromApp }
    : marketSubject ? { page: 'market', subject: marketSubject } : null;
}

// A page that failed is read again by its retry (❌ the next one asked past it).
export function canLoadMoreOf(shelf: ShelfState, shownFailure: Error | null): boolean {
  return shelf.status === 'ready' && shelf.hasMore && !shelf.loadingMore && shownFailure === null;
}

/** The open App page as one key (`<page>:<id>`), null on the list. */
export function detailIdOf(detail: AppDetail | null): string | null {
  return detail ? `${detail.page}:${appDetailId(detail)}` : null;
}

// The far-left rail is this machine's: its own Apps that are on and have a page of their own (no file to open).
// 「打开」 in an App's details goes by the same rule: it does what the App's icon on the rail does.
export function isOnRail(
  remote: LibraryRemoteDevice | null,
  apps: Pick<InstalledApps, 'isEnabled' | 'isPreinstalled' | 'mainTabOf'> | null,
  manifest: ExtensionManifest
): boolean {
  return !remote && apps !== null && apps.isEnabled(manifest.id) && !apps.isPreinstalled(manifest.id) && Boolean(apps.mainTabOf(manifest.id));
}

/** What the market says of one installed App on its row: withdrawn, deprecated, behind its upstream, an update, or gone. */
export function noticeOf(updates: MarketUpdatesSummary | null, manifest: ExtensionManifest, locale: string): InstalledRowNotice | undefined {
  if (!updates) return undefined;
  const yanked = updates.yanked[manifest.id];
  if (yanked) return { kind: 'yanked', reason: yanked.reason, installable: yanked.installable };
  const deprecated = updates.deprecated[manifest.id];
  if (deprecated) {
    return { kind: 'deprecated', note: deprecated.note, replacedBy: deprecated.replacedBy };
  }
  const behind = updates.forkBehind?.[manifest.id];
  if (behind) return { kind: 'forkBehind', ...behind };
  const update = updates.updates[manifest.id];
  if (update && compareExtensionVersions(update.version, manifest.version) > 0) return { kind: 'update', version: update.version, releaseNotes: localizedReleaseNotes(update, locale) };
  // No longer in the market: said on its row, not counted as something to do (there is nothing to do).
  if (updates.gone?.includes(manifest.id)) return { kind: 'gone' };
  return undefined;
}

/**
 * 这一个 App 此刻那颗按钮(一个按钮走完一生):没装 = 安装(装不了就说为什么);装着停用了 = 启用;
 * 有能装的新版 = 更新;能打开 = 打开;都不是 = 只说「已安装」。`item` 是它在市场上的那一版(没有就只看装着的)。
 */
export function lifecycleFor(
  { apps, installedById, updates, onRail, translate }: {
    apps: Pick<InstalledApps, 'origins' | 'isEnabled' | 'isPreinstalled'> | null;
    installedById: Map<string, ExtensionManifest> | null;
    updates: MarketUpdatesSummary | null;
    onRail: (manifest: ExtensionManifest) => boolean;
    translate: SessionTranslate;
  },
  appId: string,
  item?: Pick<MarketListItem, 'manifest' | 'cloud'>
): AppLifecycle {
  // ❌ 「安装」 for an App that may be installed.
  if (!apps || !installedById) return null;
  const installed = installedById.get(appId);
  const fork = apps.origins[appId] === 'fork';
  return appLifecycle({
    installed,
    enabled: installed ? apps.isEnabled(installed.id) : false,
    updateVersion: fork ? undefined : updates?.updates[appId]?.version,
    offered: fork ? undefined : item,
    preinstalled: apps.isPreinstalled(appId),
    canOpen: installed ? onRail(installed) : false,
  }, translate);
}

/** The resource an App's menus and links name: its detail page on the machine looked at (this one when local). */
export function appResourceOf(remote: LibraryRemoteDevice | null, updates: MarketUpdatesSummary | null, appId: string) {
  return { kind: 'app' as const, target: { kind: 'app-detail' as const, extensionId: appId, deviceId: remote?.deviceId ?? readCachedDevices().find(device => device.is_current_device)?.device_id }, facts: updates?.forkBehind?.[appId] ? ['behind' as const] : [] };
}

/** Only user-installed Apps participate in the Installed list, its counts and bulk actions. */
export function installedRowsOf(apps: Pick<InstalledApps, 'manifests' | 'isPreinstalled'> | null, query: string): ExtensionManifest[] {
  if (!apps) return [];
  return apps.manifests
    .filter((manifest) => !apps.isPreinstalled(manifest.id) && matchesAppQuery(manifest, query))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The shelf the market draws: loading while the pages in hand are for another query than the one typed. */
export function appShelfOf(shelf: ShelfState, debouncedQuery: string): ShelfState {
  return shelf.status === 'ready' && shelf.query !== debouncedQuery
    ? { status: 'loading' }
    : shelf;
}

/** The market rows read so far (none before the shelf is ready). */
export function marketRowsOf(shelf: ShelfState): MarketListItem[] {
  return shelf.status === 'ready' ? shelf.items : [];
}

/** The search box's placeholder for the tab (the experts tab: for the kind it shows). */
export function searchPlaceholderOf(tab: AppsTab, translate: SessionTranslate): string {
  if (tab === 'skills') return translate('apps.searchSkills');
  return translate(tab === 'agents' ? 'apps.searchAgents'
    : tab === 'connectors' ? 'apps.searchConnectors'
    : tab === 'experts' ? 'expert.searchExperts' : 'apps.searchApps');
}

/** One App's permission switches in flight, from the `<extensionId>\u0000<permission>` keys. */
export function pendingPermissionsIn(pendingPermissions: Partial<Record<string, true>>, appId: string): string[] {
  return Object.keys(pendingPermissions)
    .filter((key) => key.startsWith(`${appId}\u0000`))
    .map((key) => key.slice(appId.length + 1));
}

// The catalog read again while this page is open (a new version listed): the page says the newer one, as the list does.
export function productSubjectOf(marketRows: MarketListItem[], detail: Extract<AppDetail, { page: 'market' }>) {
  const listed = marketRows.find((row) => row.manifest.id === detail.subject.manifest.id);
  return listed ? { manifest: listed.manifest, cloud: listed.cloud, installRef: listed.ref } : detail.subject;
}

// 「在市场查看」 and the versions: a market App not said to be gone (the market's word not known yet: not gone).
export function isInMarket(origin: AppOrigin | undefined, updates: MarketUpdatesSummary | null, appId: string): boolean {
  return (origin === 'market' || origin === 'fork') && !updates?.gone?.includes(appId);
}
