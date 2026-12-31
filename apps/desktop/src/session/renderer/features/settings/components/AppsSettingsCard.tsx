import { useMarketShelf } from '@/components/appSlot/marketShelf';
import { AwaitingNetwork } from '@/components/connection/LinkDown';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { openWebLink } from '@renderer/lib/open-web-link';
import type { InstalledItem } from '@renderer/features/apps/installed/installed-item';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useAppDetailRequest } from '@renderer/features/apps/use-app-detail-request';
import { AddSkillButton } from '@renderer/features/apps/installed/InstalledSkills';
import { SkillMarket } from '@renderer/features/apps/skill-market/SkillMarket';
import { skillPlace } from '@renderer/features/apps/skill-market/skill-market';
import { closeAppsDetail, currentAppsLocation, moveAppsLocation, openAppsLocation, previousAppsLocation, type AppsLocation, type AppsTab } from '@renderer/features/apps/apps-location';
import { transferPercent } from '@/lib/files/transferPercent';
import { messageForUser } from '@/lib/userFacingError';
import { BookOpen, Buildings, CircleAlert, Cloud, Compass, Download, LayoutGrid, Plug, SquareTerminal, UserRound } from '@/lib/icons';
import { useCloudComputersTab } from '@/lib/billing/myCloudComputer';
import { openSidebarSession } from '@renderer/features/sidebar/sidebar-session-item';
import { expertCatalog, type Expert } from '@/lib/experts';
import type { Forging } from '@renderer/features/apps/panel/expert-forge';
import { ExpertMarket } from '@renderer/features/apps/panel/expert-market';
import { expertChoices, pickExpert } from '@renderer/features/sessions/expert-choice';
import { UI_EVENTS } from '@/lib/uiEvents';
import { action } from 'mobx';
import { observer } from 'mobx-react-lite';
import { Suspense, lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { DeviceScopeNoticeLine } from '@renderer/features/remote-hosts/device-scope-picker';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { setAppEnabled } from '@renderer/features/apps/set-app-enabled';
import { openApp, openAppInWindow, pinToDock, quitApp, unpinFromDock } from '@renderer/features/apps/app-dock';
import {
  installedApps,
  marketUpdates,
  peekInstalledApps,
  setAutoUpdate,
  setDisclosure as setDisclosureOn,
  useInstalledApps,
  WORKSPACE_APP_ID,
  type AppDisclosureLevel,
} from '@renderer/features/apps/installed-apps';
import { useReplica, refreshFailure } from '@/lib/replica';
import { writeOver } from '../../../../../lib/messages/replicaWrite';
import { Unknown } from '@/components/ui/Unknown';
import { NEW_SESSION_DRAFT_KEY, composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { PageHeader } from '@renderer/lib/components/page-header';
import { log } from '@renderer/utils/logger';
import { rpc, rpcOn } from '@renderer/lib/ipc';
import { installAgreedOn } from '@shared/extensions/install-agreed-on';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import type { ConsentPrompt } from '@renderer/features/apps/app-consent';
import { ConsentBody } from '@/components/appBundle/ConsentDetails';
import { askInShell, installConsentPrompt, type InstallConsentAsk } from '@renderer/features/apps/install-consent';
import { alsoOnMachines, INSTALL_CONSENT_HUMAN_WINDOW_MS, type InstallGrant, type InstallAlsoOnMachine } from '@shared/extensions/host-actions';
import { findRemoteHostsBridge } from '@shared/remote-hosts';
import { installedElsewhere } from '@renderer/features/apps/installed-elsewhere';
import { appAgentStatus, appDataBytes, marketChanged, marketEntry, marketSearch, marketShelf, MarketUnreachable, useMarketInstallRanking } from '@renderer/features/apps/market-replicas';
import { revokedPermissions } from './NotificationSettingsCard';
import { AgentMarketContent, type AgentMarketFilter } from '@renderer/features/apps/panel/agent-market-content';
import { AddConnectorButton, ConnectorMarketPage } from '@renderer/features/apps/panel/connector-market-page';
import { connectorPlace } from '@renderer/features/apps/panel/connector-market-catalog';
import { DesktopAppMarket } from '@renderer/features/apps/panel/desktop-app-market';
import { MarketDetailConfirmations } from '@renderer/features/apps/panel/market-detail-dialog';
import { MarketAppDevices } from '@renderer/features/apps/panel/market-detail-app-devices';
import { useBrowseList } from '@renderer/features/apps/panel/use-browse-list';
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list';
import type { AppLifecycle } from '@renderer/features/apps/panel/app-lifecycle-button';
import { AppManagePage } from '@renderer/features/apps/panel/app-manage-page';
import { AppProductPage } from '@renderer/features/apps/panel/app-product-page';
import { AppPromptsSection } from '@renderer/features/library/prompts/prompt-library-view';
import { createAppOperations, AppOperationsContext, pendingLabel, type AppPendingAction } from '@renderer/features/apps/panel/app-pending';
import { AppMonogram } from '@renderer/features/apps/panel/app-monogram';
import { ShelfSkeleton } from '@renderer/features/apps/panel/app-skeletons';
import '@renderer/features/apps/panel/apps-panel.css';
import '@renderer/features/apps/panel/app-store.css';
import { Button } from '@renderer/lib/ui/button';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { MarketRailList, MarketRailRow, MarketShell } from '@renderer/features/apps/panel/market-rail';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import {
  localizedManifestText,
  type MarketCategory,
} from '@shared/extensions/catalog';
import type { MarketListItem, MarketSourceRef } from '@shared/extensions/market';
import { marketDownloadProgressChannel, marketRefreshedChannel } from '@shared/extensions/marketEvents';
import type { MarketRefreshed } from '@shared/extensions/market-snapshot';
import { declaredContexts, type ExtensionManifest } from '@shared/extensions/manifest';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import {
  appDetailOf,
  appResourceOf,
  canLoadMoreOf,
  detailIdOf,
  appShelfOf,
  installedPlaceOf,
  visibleMarketLocation,
  marketScopeLocation,
  installedRowsOf,
  isInMarket,
  isOnRail,
  lifecycleFor,
  MARKET_REOPEN_MIN_MS,
  marketRowsOf,
  marketSearchArgs,
  marketStaleTime,
  noticeOf,
  pendingPermissionsIn,
  productSubjectOf,
  searchPlaceholderOf,
  shelfStateOf,
  subjectIn,
  takenBack,
  type AppDetail,
  type MarketSubject,
  type ShelfState,
} from './apps-settings-derive';

// 打开那一栏才读它:账单、登录客户端都随它来。
const CloudComputerPane = lazy(() => import('@/components/cloudComputer/CloudComputerPane').then((module) => ({ default: module.CloudComputerPane })));

export const AppsSettingsCard = observer(function AppsSettingsCard({ onOpenAgentDetail, installedPage, renderInstalledApps, onOpenInstalledApp }: {
  onOpenAgentDetail?: (agentId: string) => void;
  /** What is installed, drawn under the header in place of the market while the location says Installed. */
  installedPage?: ReactNode;
  renderInstalledApps?: (items: readonly InstalledItem[], state: { loading?: boolean; error?: boolean }) => ReactNode;
  onOpenInstalledApp?: (appId: string) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const inventoryOnly = !!renderInstalledApps;
  // #6264 资源库看的是哪台咕咕:本机是全局那份清单与 `rpc.extensions`;另一台咕咕桌面是它自己的那份,
  // 动作经设备 RPC 转到它的主进程,它自己的窗口跟着补上 / 撤下 tab。页面长相不变。
  const library = useLibraryHost();
  const host = library.extensions;
  const api = host.api;
  const remote = library.remote;
  // 看的是另一台机器、它此刻连不上:市场清单问不了(问了只会挂满超时)。
  const machineOffline = Boolean(remote && !remote.online);
  const remoteRef = useRef(remote);
  remoteRef.current = remote;
  const hostKeyRef = useRef(host.key);
  hostKeyRef.current = host.key;
  // A machine that is offline is not asked; what was read of it is drawn read-only (this and the three reads below).
  const installed = useInstalledApps(host.key, { read: !machineOffline });
  const apps = installed.state === 'value' ? installed.value : null;
  const updatesReading = useReplica(marketUpdates, [host.key], { read: !machineOffline });
  const updates = updatesReading.state === 'value' ? updatesReading.value.summary ?? null : null;
  // 别的机器读清单没读到(离线 / server 太旧 / 问不通):页面上说一句人话,❌ 弹一条带原文的失败 toast。
  const revokedReading = useReplica(revokedPermissions, [host.key], { read: !machineOffline });
  const revoked = revokedReading.state === 'value' ? revokedReading.value : null;
  // #6387
  const agentStatusReading = useReplica(appAgentStatus, [host.key], { read: !machineOffline });
  const agentStatus = agentStatusReading.state === 'value' ? agentStatusReading.value : null;
  const inventoryError = refreshFailure(installed) ?? refreshFailure(revokedReading) ?? refreshFailure(agentStatusReading);
  const notice = deviceScopeNotice(
    { remote, error: inventoryError, hasData: installed.state === 'value', cloud: remoteHostsStore.cloudScope(remote?.deviceId) },
    translate
  );
  const showConfirm = useShowModal('confirmActionModal');
  const { navigate } = useNavigate();
  // 云电脑:这套安装卖得了(有管家、有账单)才有这一栏。
  const computersTab = useCloudComputersTab();
  // Where on the Apps page (apps-location): the tab, the open App page; changes go through apps-location.
  const remembered = currentAppsLocation();
  const location = useMemo(() => visibleMarketLocation(remembered, computersTab), [remembered, computersTab]);
  const tab = location.tab;
  const installedPlace = installedPlaceOf(location);
  // Kept across the tabs: the forge sends people to the skill market and they come back to what they had picked.
  const [forging, setForging] = useState<Forging | null>(null);
  const lastInstalled = useRef(installedPlace);
  const setTab = (next: AppsTab) => {
    if (next === remembered.tab) return;
    moveAppsLocation((place) => {
      // The Installed place the tabs share.
      const carried = installedPlaceOf(visibleMarketLocation(place, computersTab));
      return {
        ...place, tab: next, detail: undefined, scroll: undefined,
        installed: carried && { ...carried, scroll: undefined, query: undefined, focusId: undefined },
      };
    });
  };
  const accountShelf = useMarketShelf();
  const extra = host.local ? accountShelf : null;
  const [onExtra, setOnExtra] = useState(false);
  const extraSelected = !!extra && onExtra && tab !== 'computer' && !installedPlace && !location.detail;
  const selectScope = (value?: string) => {
    setOnExtra(value === 'extra');
    if (value === 'installed' && !installedPlace) {
      moveAppsLocation((here) => marketScopeLocation(here, computersTab, lastInstalled.current ?? { deviceId: here.deviceId }));
    } else if ((value === 'market' || value === 'extra') && installedPlace) {
      lastInstalled.current = { ...installedPlace, focusId: undefined };
      moveAppsLocation((here) => marketScopeLocation(here, computersTab, undefined));
    }
  };
  const [agentCategory, setAgentCategory] = useState<AgentMarketFilter>('all');
  const [chip, setChip] = useState<'all' | MarketCategory>('all');
  // 刚在产品页里装好的那一个:那一页头下面说一句「装好了」和去哪找它。
  const [justInstalled, setJustInstalled] = useState<string | null>(null);
  // 进产品页从顶上看起;回清单回到刚才滚到的地方(照 Mac App Store 的返回)。滚的是外面那一层页面。
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => !!element && !!rootRef.current?.contains(element),
    getCommands: () => !searchRef.current?.isConnected ? [] : [{ id: 'app.find', execute: () => searchRef.current?.focus() }],
  });

  const scroller = () => scrollingAncestor(rootRef.current);
  // The connector and skill markets keep their own words, pages and scroll (@@@market-listing).
  const place = location.installed || extraSelected ? null : tab === 'connectors' ? connectorPlace : tab === 'skills' ? skillPlace : null;
  const [query, setQuery] = useState('');
  // 搜索词打到服务端去,所以敲字要缓一拍 —— 每个字符一趟请求是在替用户刷自己的清单接口。
  const debouncedQuery = useDebounce(tab === 'market' ? query.trim() : '', 250);
  // Loading more is a new key: the pages already drawn stay drawn from the previous key until it lands, and when it fails.
  const [paging, setPaging] = useState({ query: '', pages: 1 });
  const pages = paging.query === debouncedQuery ? paging.pages : 1;
  const shelfReading = useReplica(marketShelf, machineOffline || inventoryOnly ? null : [host.key]);
  // The market's home (featured, its order, popular) is drawn from the shelf and the install ranking together: read with
  // the shelf, and the home waits for it (an unreadable ranking = the catalog's order). ❌ The home drawn without it and
  // re-sorted when it lands: the first open of Apps showed one page, then another.
  const rankingReading = useMarketInstallRanking(!machineOffline && !inventoryOnly);
  const searchArgs = marketSearchArgs(machineOffline, inventoryOnly, debouncedQuery, host.key, pages);
  const searchReading = useReplica(marketSearch, searchArgs);
  const searchBefore = useReplica(marketSearch, searchArgs && pages > 1 ? [host.key, debouncedQuery, pages - 1] : null, { read: false });
  const fullShelf = shelfReading.state === 'value' ? shelfReading.value : null;
  // A failed read is said above the market with a retry; what was read stays drawn.
  const shownFailure = debouncedQuery === '' ? refreshFailure(shelfReading) : refreshFailure(searchReading);
  const shelf: ShelfState = useMemo(
    (): ShelfState => shelfStateOf(debouncedQuery, fullShelf, shelfReading.state, rankingReading.state, searchReading, searchBefore),
    [debouncedQuery, fullShelf, shelfReading.state, rankingReading.state, searchReading, searchBefore]
  );
  const retryShelf = () => {
    if (debouncedQuery === '') void marketShelf.refresh(host.key);
    else void marketSearch.refresh(host.key, debouncedQuery, pages);
  };
  // 后台那趟没取到:手上那份照旧画,页头安静写一句「上次更新于 …」(那份的时刻)。❌ 弹错、❌ 错误面板。
  const [marketStale, setMarketStale] = useState<string | null>(null);
  // Market pages' subjects read for Apps the list has not got (a link, a page of the list not read yet), by id.
  const [subjects, setSubjects] = useState<Record<string, MarketSubject>>({});
  const subjectOf = (appId: string): MarketSubject | undefined => subjectIn(shelf, subjects, appId);
  const keepSubject = (subject: MarketSubject) => setSubjects((known) => ({ ...known, [subject.manifest.id]: subject }));
  const skillId = location.detail?.page === 'skill' ? location.detail.extensionId : undefined;
  const page = skillId ? undefined : location.detail;
  const marketSubject = page?.page === 'market' ? subjectOf(page.extensionId) : undefined;
  const detail: AppDetail | null = appDetailOf(page, marketSubject);
  // An App page is a step of the back stack (apps-location): leaving the list records how far down it was.
  const openPage = (next: NonNullable<AppsLocation['detail']>) => {
    if (!location.detail) moveAppsLocation((here) => ({ ...visibleMarketLocation(here, computersTab), scroll: scroller()?.scrollTop ?? 0 }));
    const here = visibleMarketLocation(currentAppsLocation(), computersTab);
    openAppsLocation({ ...here, installed: next.page === 'market' || next.page === 'skill' ? undefined : here.installed, detail: next });
  };
  const replacePage = (next: NonNullable<AppsLocation['detail']>) => moveAppsLocation((here) => ({ ...visibleMarketLocation(here, computersTab), detail: next }));
  const clearPage = () => moveAppsLocation((here) => ({ ...visibleMarketLocation(here, computersTab), detail: undefined }));
  const libraryOperations = useContext(AppOperationsContext);
  const [panelOperations] = useState(() => libraryOperations ?? createAppOperations());
  const operations = libraryOperations ?? panelOperations;
  const operationKey = (id: string) => JSON.stringify([host.key, id]);
  const operation = (id: string) => operations.get(operationKey(id));
  const beginPending = action((id: string, phase: AppPendingAction, percent?: number) => {
    operations.set(operationKey(id), { phase, percent });
  });
  const endPending = action((id: string) => {
    if (operation(id)?.phase) operations.delete(operationKey(id));
  });
  const finishVersion = action((id: string, version: string, error?: string) => {
    operations.set(operationKey(id), { result: { version, error } });
  });
  // Permission switches in flight, as `<extensionId>\u0000<permission>`, same shape.
  const [pendingPermissions, setPendingPermissions] = useState<Partial<Record<string, true>>>({});
  const permissionsInFlight = useRef<Partial<Record<string, true>>>({});
  // On/off switches in flight, by extension id.
  const [switching, setSwitching] = useState<Partial<Record<string, true>>>({});


  // `useSessionMessages` hands back a fresh closure every render, so keying an
  // effect on it turns "read once on mount" into "read on every render" — and
  // since the read writes the observable store this component observes, that is
  // an unbounded loop hammering IPC. Hold the current one in a ref instead and
  // let `refresh` be what it actually is: an action, not a render-derived value.
  const translateRef = useRef(translate);
  translateRef.current = translate;


  const refresh = useCallback(async () => {
    try {
      // Both reads, every time. `refresh` is called precisely at the moments the
      // inventory changed — after an install, after an uninstall — so gating it
      // on `isLoaded` made it a no-op exactly then: on the real machine an
      // uninstalled extension kept its card, with live-looking switches, while
      // `extensions.list` had already dropped it. (The same guard previously
      // skipped the withdrawal read as well, drawing every switch ON while main
      // enforced a host as off.) The screen that manages this inventory reads
      // it; one list call is not worth a stale one.
      const hostKey = hostKeyRef.current;
      // What the market says is about what is installed: read again with it (unread, the page's own read is on its way).
      if (marketUpdates.peek(hostKey).state !== 'unknown') void marketUpdates.refresh(hostKey);
      // Not read yet: the read this page's mount began is the one (❌ a second); read already: read again now. A read that
      // fails is thrown (❌ every switch drawn on while main enforces one off).
      await Promise.all([installedApps, revokedPermissions, appAgentStatus]
        .map((model) => (model.peek(hostKey).state === 'unknown' ? model.fetch(hostKey) : model.reread(hostKey))));
    } catch (error) {
      log.error('extension inventory unreadable:', error);
      // 别的机器:那一句话在页头(deviceScopeNotice,从读数来),不弹 toast。
      if (remoteRef.current) return false;
      // The toast reaches whoever is on the other tab.
      toast({
        title: translateRef.current('apps.loadFailed'),
        description: messageForUser(error),
        tier: 'error',
        action: { label: translateRef.current('apps.retry'), onClick: () => void refresh() },
      });
    }
  }, []);

  const canLoadMore = canLoadMoreOf(shelf, shownFailure);
  const loadMore = () => {
    if (!canLoadMore || debouncedQuery === '') return;
    setPaging({ query: debouncedQuery, pages: pages + 1 });
  };

  // 底部哨兵:滚到它就取下一页 —— 往下滚本身就是「我还要看」,❌ 不再要一次点击
  // (owner 2026-09-14:「我不要手动点才能加载更多,下滚不就可以加载更多了吗」)。
  // 翻页看不看得见,靠的是一页只放 12 张、底下写着取到第几条,不是靠一个按钮。
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !canLoadMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMoreRef.current();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  // 产品页铺开时整个清单卸掉、页脚那一行跟着没了;回来以后是新的一行,要重新盯上(`detail` 进依赖)。
  }, [canLoadMore, tab, detail]);

  const detailId = detailIdOf(detail) ?? skillId;
  // An App opened from the market list: its page beside the list (Obsidian's plugin browser); from its settings page it is
  // the whole page, its back button returns there.
  const fromSettings = previousAppsLocation()?.detail?.page === 'manage';
  const browsing = detail?.page === 'market' && !fromSettings && tab === 'market' ? detail : null;
  // An App's page opens at its top; the list comes back as far down as it was left.
  useLayoutEffect(() => {
    const scrolled = scroller();
    if (scrolled && (detailId || !place)) scrolled.scrollTop = detailId ? 0 : location.scroll ?? 0;
  }, [detailId, tab]);
  useBrowseList(rootRef, scroller, browsing?.subject.manifest.id ?? skillId, shelf.status === 'ready' ? shelf.items.length : 0);

  /**
   * 一个扩展当前在市场上的那一版:先看已经取到的页(清单是分页的),没有就定点问一次。
   * null = 市场里没有它;市场读不到就 reject —— 两者对人说的不一样。
   */
  const shelfItemFor = useCallback(
    async (appId: string): Promise<MarketListItem | null> =>
      fullShelf?.items.find((item) => item.manifest.id === appId) ?? (await marketEntry.fetch(hostKeyRef.current, appId)),
    [fullShelf]
  );
  const withShelfItem = async (appId: string, name: string, act: (item: MarketListItem) => void): Promise<void> => {
    try {
      const item = await shelfItemFor(appId);
      if (item) act(item);
      else toast({ title: translate('apps.notInMarket', { name }), tier: 'error' });
    } catch (error) {
      log.warn('market entry unreadable:', error);
      toast({
        title: translate('apps.marketUnavailable'),
        tier: 'error',
        action: { label: translate('apps.retry'), onClick: () => void withShelfItem(appId, name, act) },
      });
    }
  };

  // 下载站那一趟回来了(打开这一页时去的那趟,或者别处 —— 启动、安装 —— 去的):变了,市场这一块和「有新版 / 被撤回」
  // 一起从新的那份重读(两边永远是同一刻,10-08 的一致性);没变什么都不重画;没取到,照旧画手上那份、页头写「上次更新于 …」。
  const onMarketRefreshed = (refreshed: MarketRefreshed) => {
    if (refreshed.outcome === 'failed') {
      setMarketStale(refreshed.fetchedAt);
      return;
    }
    setMarketStale(null);
    // 变了:这台机器的市场那几份重读(推送和回答报的同一刻只读一回,marketChanged 按那一刻去重);画着的那份就是这一刻的也不读。
    if (refreshed.outcome !== 'changed' || !marketChanged(host.key, refreshed.fetchedAt)) return;
    // 本机那份「有新版」由 wireMarketRefresh 跟着推送重查;别的机器的推送未必转得过来,这里查。
    if (!host.local) void marketUpdates.refresh(host.key);
  };
  const onMarketRefreshedRef = useRef(onMarketRefreshed);
  onMarketRefreshedRef.current = onMarketRefreshed;
  useEffect(() => {
    if (inventoryOnly) return;
    return host.onEvent(marketRefreshedChannel, (refreshed) => onMarketRefreshedRef.current(refreshed));
  }, [host, inventoryOnly]);

  const shown = useContext(SurfaceShownContext);
  const openedAt = useRef<number | null>(null);
  useEffect(() => {
    // 那台机器离线:一问都不发(问不到只会挂满超时),照旧画上次读到的那份、只读。
    if (!shown || (remote && !remote.online)) return;
    if (openedAt.current !== null && Date.now() - openedAt.current < MARKET_REOPEN_MIN_MS) return;
    openedAt.current = Date.now();
    // With it 「有什么要告诉你的」 too (spec:启动时一次、打开设置页时一次,❌ 轮询;启动时那一次是 wire-market-refresh 的)。
    void refresh();
    if (inventoryOnly) return;
    // A remount forgets openedAt. The shared shelf still knows when it was read for this host.
    // A restored shelf is stale, so it always checks the index behind the first frame.
    const held = marketShelf.peek(host.key);
    if (held.state === 'value' && !held.stale && !held.error) return;
    void api
      .marketRefresh()
      .then((result) => {
        if (result.success && result.data) onMarketRefreshedRef.current(result.data);
      })
      .catch((error: unknown) => log.warn('App market refresh not asked:', error));
  }, [refresh, shown, inventoryOnly, host.key]);

  /**
   * 从市场装:装法只有一条 —— main 的 installExtensionFromMarket(群里的「用 X 打开」、首启那一页、agent 的 app_install 走的
   * 也是它,161 10-15)。main 下载、比对指纹、解包、读 manifest,把要问的交回来(`consent: return`);这个窗口问(另一台
   * 机器的 App 也在这里问),点了头再带着指纹去装(`given`,用的就是刚才那一份,不再下一遍)。下载进度照旧推给卡片。
   *
   * ⚠️ 用户点头的是「这个包声明了什么」:main 读的是解开的那一份 manifest,不是清单上那张卡片写的。
   */
  const installFromShelf = async (ref: MarketSourceRef, appId?: string, options: { singleMachine?: boolean } = {}) => {
    const { singleMachine = false } = options;
    if (appId) {
      if (operation(appId)?.phase) return;
      beginPending(appId, 'inspecting');
    }
    const stopProgress = host.onEvent(marketDownloadProgressChannel, ({ extensionId: id, received, total }) => {
      if (id === appId && operation(id)?.phase && operation(id)?.phase !== 'installing') {
        beginPending(id, 'downloading', total > 0 ? transferPercent(received, total) : undefined);
      }
    });
    try {
      const handed = await api.installFromMarket({ ref, consent: { kind: 'return' } });
      if (!handed.success || !handed.data) throw new Error(handed.error ?? '');
      if (handed.data.outcome !== 'ask') return;
      const { ask, asks } = handed.data;
      // 第一次装、什么都不要的,以及同来源、不多要权限的更新:点「安装」本身就是同意(main 的 installPlan 判的,
      // #7059 原型「什么权限都不要的直接装」)。
      if (!asks) {
        await completeMarketInstall(ask);
        return;
      }
      // Installing on another machine: the sheet names it, every sentence (main there does not know it is asked from here).
      const machine = remoteRef.current?.deviceLabel;
      const prompt = installConsentPrompt(machine ? { ...ask, machine } : ask, ask.manifest);
      // owner 10-16「装的时候一次选好装到哪几台」: the person's other online computers, each by name, ticked in the same sheet.
      const alsoOn = singleMachine ? undefined : alsoOnMachines(findRemoteHostsBridge()?.listDevices() ?? [], remoteRef.current?.deviceId);
      await askToInstall(prompt, ask.manifestDigest, ask.given, async (also) => {
        await completeMarketInstall(ask);
        for (const deviceId of also ?? []) await installOnAlso(deviceId, alsoOn?.find((one) => one.id === deviceId)?.label ?? deviceId, ask);
      }, machine, alsoOn, singleMachine);
    } catch (error) {
      finishVersion(ref.extensionId, ref.version, messageForUser(error));
      log.error('extension market install failed:', error);
      toast({
        title: translateRef.current('apps.installFailed'),
        description: messageForUser(error),
        tier: 'error',
        action: {
          label: translateRef.current('apps.retry'),
          onClick: () => void installFromShelf(ref, appId, options),
        },
      });
    } finally {
      stopProgress();
      if (appId) endPending(appId);
    }
  };

  const switchVariant = async (manifest: ExtensionManifest, name: string) => {
    if (operation(manifest.id)?.phase) return;
    beginPending(manifest.id, 'inspecting');
    try {
      const handed = await api.switchVariant(manifest.id, name, { kind: 'return' });
      if (!handed.success || !handed.data) throw new Error(handed.error ?? 'App variant unreadable');
      if (handed.data.outcome !== 'ask') { await refresh(); return; }
      const { ask, asks } = handed.data;
      const complete = () => installing(
        ask.manifest,
        () => api.switchVariant(manifest.id, name, { kind: 'given', digest: ask.manifestDigest }),
        () => switchVariant(manifest, name),
      );
      if (!asks) { await complete(); return; }
      const machine = remoteRef.current?.deviceLabel;
      const prompt = installConsentPrompt(machine ? { ...ask, machine } : ask, ask.manifest);
      await askToInstall(prompt, ask.manifestDigest, ask.given, complete, machine);
    } catch (error) {
      toast({ title: translateRef.current('apps.switchFailed'), description: messageForUser(error), tier: 'error' });
    } finally {
      endPending(manifest.id);
    }
  };

  /**
   * One way to ask, for every install here: with 「给哪些 agent」 (D-30) in the shell's sheet, else in the session page's own
   * dialog. `agreed` runs on a yes; this resolves once the shell's sheet is answered (the dialog answers on its own).
   */
  const askToInstall = async (
    prompt: ConsentPrompt,
    digest: string,
    given: InstallGrant | undefined,
    agreed: (alsoOn?: string[]) => Promise<void>,
    /** Another machine's App page: the one it installs on (its agents are that machine's). */
    machine?: string,
    /** owner 10-16: the person's other computers it may also go on, with the same yes. */
    alsoOn?: InstallAlsoOnMachine[],
    waitForAnswer = false
  ) => {
    const inShell = given || alsoOn?.length || waitForAnswer
      ? askInShell(prompt, `${digest}:${Date.now()}`, INSTALL_CONSENT_HUMAN_WINDOW_MS, given, undefined, machine, alsoOn)
      : null;
    if (inShell) {
      const answer = await inShell;
      if (answer.outcome === 'confirmed') await agreed(answer.alsoOn);
      return;
    }
    const description = prompt.details ? <ConsentBody description={prompt.description} details={prompt.details} /> : prompt.description;
    if (waitForAnswer) {
      await new Promise<void>((resolve, reject) => showConfirm({
        ...prompt,
        description,
        onSuccess: () => { void agreed().then(resolve, reject); },
        onClose: resolve,
      }));
      return;
    }
    showConfirm({ ...prompt, description, onSuccess: () => void agreed() });
  };

  /** owner 10-16 The same release on another of the person's computers, with the yes given in the sheet (`installAgreedOn`). */
  const installOnAlso = async (deviceId: string, label: string, ask: InstallConsentAsk): Promise<void> => {
    try {
      const ref = { extensionId: ask.manifest.id, version: ask.manifest.version };
      await installAgreedOn((consent) => rpcOn(deviceId).extensions.installFromMarket({ ref, consent }), async () => ({ digest: ask.manifestDigest }));
      toast({ title: translateRef.current('apps.bundleCardInstalledOn', { machine: label }), tier: 'success' });
    } catch (error) {
      log.error('extension market install on another computer failed:', { deviceId, error });
      toast({
        title: translateRef.current('apps.installFailedOn', { machine: label }),
        description: messageForUser(error),
        tier: 'error',
        action: { label: translateRef.current('apps.retry'), onClick: () => void installOnAlso(deviceId, label, ask) },
      });
    }
  };

  /** A market App the person agreed to (`given`): main installs the very bytes it read for that consent. */
  const completeMarketInstall = (ask: InstallConsentAsk): Promise<void> =>
    installing(
      ask.manifest,
      () => api.installFromMarket({
        ref: { extensionId: ask.manifest.id, version: ask.manifest.version },
        consent: { kind: 'given', digest: ask.manifestDigest },
      }),
      () => completeMarketInstall(ask)
    );

  /** Installing one App, as its card shows it: busy, then the list read again, its tabs, 「装好了」 — or why not, with a retry. */
  const installing = async (
    manifest: ExtensionManifest,
    run: () => Promise<{ success: boolean; error?: string }>,
    retry: () => Promise<void>
  ) => {
    if (operation(manifest.id)?.phase === 'installing') return;
    beginPending(manifest.id, 'installing');
    // 「装好了」那句只给第一次装上的;更新、换版本不说(它本来就在)。
    const firstInstall = apps === null || !apps.manifests.some((entry) => entry.id === manifest.id);
    try {
      const result = await run();
      if (!result.success) {
        throw new Error(result.error ?? '');
      }
      // This window's tab providers follow the list, no restart; another machine's follow in its own window.
      // With what is installed, its 「有新版」 (cleared, or the next one after the version just installed).
      await refresh();
      if (firstInstall) setJustInstalled(manifest.id);
      else if (peekInstalledApps(host.key)?.manifests.some((entry) => entry.id === manifest.id && entry.version === manifest.version)) {
        finishVersion(manifest.id, manifest.version);
      }
      // "Did it work" and "what next" in one breath: the tab is where it went.
      // What a task's「+」lists: the App's own page, by its name in this language (installedExtensions → mainTabOf); an App
      // whose tabs only open files or come one per task has nothing there to put, and says nothing about it.
      const name = localizedManifestText(manifest, locale).name;
      const hasPage = manifest.contributes.tabs.some((tab) => declaredContexts(tab).length === 0 && !tab.perSession);
      toast({
        title: translateRef.current(firstInstall ? 'apps.installed' : 'marketDetail.updated', { name }),
        ...(hasPage ? { description: translateRef.current('apps.installedNext', { name }) } : {}),
        tier: 'success',
      });
    } catch (error) {
      finishVersion(manifest.id, manifest.version, messageForUser(error));
      // Consent was given for this digest; retrying resends it, and the installer
      // still refuses if what it reads changed underneath.
      toast({
        title: translateRef.current('apps.installFailed'),
        description: messageForUser(error),
        tier: 'error',
        action: {
          label: translateRef.current('apps.retry'),
          onClick: () => void retry(),
        },
      });
    } finally {
      endPending(manifest.id);
    }
  };

  /**
   * Optimistic: the switch moves on the click and the write follows. If the
   * write fails the switch moves back and says why, with a way to try again.
   * Holding the switch still until IPC returns made every toggle feel ignored.
   */
  const setPermissionGranted = async (
    manifest: ExtensionManifest,
    permission: string,
    granted: boolean
  ) => {
    const key = `${manifest.id}\u0000${permission}`;
    if (permissionsInFlight.current[key]) return;
    permissionsInFlight.current = { ...permissionsInFlight.current, [key]: true };
    setPendingPermissions(permissionsInFlight.current);
    const apply = (list: readonly string[], on: boolean) =>
      on ? list.filter((entry) => entry !== permission) : [...new Set([...list, permission])];
    const take = (revoked: (current: string[]) => string[]) => (current: Record<string, string[]> | undefined) =>
      current && { ...current, [manifest.id]: revoked(current[manifest.id] ?? []) };
    try {
      // What main enforces wins over what was assumed; refused and unreadable again, back to what was read before (I4).
      await writeOver(revokedPermissions, [host.key], take((list) => apply(list, granted)), async () => {
        const result = await api.setPermissionGranted({ extensionId: manifest.id, permission, granted });
        if (!result.success || !result.data) throw new Error(result.error ?? '');
        return result.data.revoked;
      }, (settled) => take(() => settled));
    } catch (error) {
      toast({
        title: translateRef.current('apps.permissionChangeFailed'),
        description: messageForUser(error),
        tier: 'error',
        action: {
          label: translateRef.current('apps.retry'),
          onClick: () => void setPermissionGranted(manifest, permission, granted),
        },
      });
    } finally {
      const { [key]: _done, ...rest } = permissionsInFlight.current;
      permissionsInFlight.current = rest;
      setPendingPermissions(rest);
    }
  };

  /** 可用/不可用 — the rung between installed and uninstalled; optimistic, with rollback. */
  const switchApp = async (manifest: ExtensionManifest, enabled: boolean) => {
    if (switching[manifest.id]) return;
    setSwitching((current) => ({ ...current, [manifest.id]: true }));
    try {
      await setAppEnabled(manifest, enabled, host);
    } catch (error) {
      log.error('extension switch refused:', error);
      toast({
        title: translateRef.current('apps.switchFailed'), description: messageForUser(error),
        tier: 'error',
        action: {
          label: translateRef.current('apps.retry'),
          onClick: () => void switchApp(manifest, enabled),
        },
      });
    } finally {
      setSwitching(({ [manifest.id]: _done, ...rest }) => rest);
    }
  };

  const onRail = (manifest: ExtensionManifest) => isOnRail(remote, apps, manifest);
  const dockToggle = (manifest: ExtensionManifest) =>
    !onRail(manifest)
      ? undefined
      : () =>
          void (apps!.dock.includes(manifest.id) ? unpinFromDock : pinToDock)(manifest.id).catch((error: unknown) => {
            log.error('dock change refused:', error);
            toast({ title: translateRef.current('apps.dockFailed'), description: messageForUser(error), tier: 'error' });
          });
  const setDisclosure = async (manifest: ExtensionManifest, level: AppDisclosureLevel) => {
    try {
      await setDisclosureOn(host.key, manifest.id, level);
    } catch (error) {
      log.error('extension disclosure refused:', error);
      toast({ title: translateRef.current('apps.disclosureFailed'), description: messageForUser(error), tier: 'error' });
    }
  };

  // #6646 The chat's own forward page sends it (ExtensionForwardHost); exporting to a file is a row there.
  const forwardApp = (manifest: ExtensionManifest) => {
    window.dispatchEvent(new CustomEvent(UI_EVENTS.forwardApp, { detail: { extensionId: manifest.id, name: localizedManifestText(manifest, locale).name, version: manifest.version } }));
  };

  /**
   * Every App goes out one way, a readable one or a folder no manifest this build runs (an older apiVersion among
   * them) — that one by its folder name, which is its id.
   */
  const confirmUninstall = (app: { id: string; name: string }) => {
    showConfirm({
      title: translate('apps.uninstallConfirmTitle', { name: app.name }),
      description: translate('apps.uninstallConfirmDescription', { name: app.name }),
      confirmLabel: translate('apps.uninstallAction'),
      variant: 'destructive',
      onSuccess: () => void uninstall(app),
    });
  };

  /**
   * Main's uninstall, and nothing else: its tabs are taken back by the inventory event every window follows
   * (`extensionsInventoryChangedChannel` → `resyncInstalledExtensionTabs`), which main sends before it answers.
   */
  const uninstall = async (app: { id: string; name: string }) => {
    if (operation(app.id)?.phase) return;
    beginPending(app.id, 'uninstalling');
    try {
      // A machine picked in the device picker that cannot be reached rejects instead of answering: the same failure.
      // I10 Off the last of the person's computers: its grants in chats go with it.
      const lastAnywhere = !(await installedElsewhere(app.id, remoteRef.current?.deviceId ?? null));
      const result = await host.api.uninstall({ extensionId: app.id, lastAnywhere });
      if (!result.success) throw new Error(result.error ?? '');
      await refresh();
      // 它的设置页随它一起没了:回到进来的地方(市场页还在,按钮回到「安装」);从别处直接进来的回「已安装」。
      const here = currentAppsLocation();
      if (here.detail?.page === 'manage' && here.detail.extensionId === app.id) {
        closeAppsDetail({ ...here, tab: 'market', detail: undefined, installed: { deviceId: here.deviceId } });
      }
      setJustInstalled((current) => (current === app.id ? null : current));
      // Uninstall is the one irreversible action here. When the bundle is on the
      // shelf the way back is one click on the toast; a hand-picked folder has
      // no shelf copy, so the toast only reports.
      // The market unreadable is said as such; its 「重新安装」 asks the market again on the click.
      const onShelf = await shelfItemFor(app.id).catch((error: unknown) => {
        log.warn('market entry unreadable:', error);
        return 'unreadable' as const;
      });
      const reinstall = () => void withShelfItem(app.id, app.name, (item) => void installFromShelf(item.ref, app.id));
      toast({
        title: translate('apps.uninstalled', { name: app.name }),
        tier: 'success',
        ...(onShelf === 'unreadable'
          ? { description: translate('apps.reinstallMarketUnreadable'), action: { label: translate('apps.reinstall'), onClick: reinstall } }
          : onShelf && { action: { label: translate('apps.reinstall'), onClick: () => void installFromShelf(onShelf.ref, app.id) } }),
      });
    } catch (error) {
      toast({
        title: translate('apps.uninstallFailed'),
        description: messageForUser(error),
        tier: 'error',
        action: { label: translate('apps.retry'), onClick: () => void uninstall(app) },
      });
    } finally {
      endPending(app.id);
    }
  };

  // ── derived views ───────────────────────────────────────────────────────
  const installedById = useMemo(() => (apps ? new Map(apps.manifests.map((manifest) => [manifest.id, manifest])) : null), [apps]);

  const lifecycleOf = (appId: string, item?: Pick<MarketListItem, 'manifest' | 'cloud'>): AppLifecycle =>
    lifecycleFor({ apps, installedById, updates, onRail, translate }, appId, item);

  const runLifecycle = (appId: string, state: AppLifecycle, item?: MarketListItem) => {
    const installed = installedById?.get(appId);
    if (!state) return;
    if (state.kind === 'get' && item) void installFromShelf(item.ref, appId);
    // 更新:没新增权限直接换(按「更新」本身就是同意,spec「装与卸」);新增了的照旧问那几项。
    else if (state.kind === 'update') void installFromShelf({ extensionId: appId, version: state.version }, appId, { singleMachine: !item });
    else if (state.kind === 'enable' && installed) void switchApp(installed, true);
    else if (state.kind === 'open') openApp(appId);
  };


  /**
   * 「用这个专家」: the composer that opened the market (its 「去市场找更多」) gets it and is shown again; otherwise the
   * new-agent page. A quick prompt clicked on its page goes into that composer too.
   */
  const takeExpert = (expert: Expert, prompt?: string) => {
    const composer = expertChoices.takeMarketComposer();
    const draftKey = composer?.draftKey ?? NEW_SESSION_DRAFT_KEY;
    pickExpert(draftKey, expert);
    if (prompt) composerDrafts.set(draftKey, prompt);
    if (composer) composer.reopen();
    else navigate('new-session');
  };

  /** 「对 agent 说」点一句:新建任务那一页,这句已经填在输入框里(它读新建框那一格草稿)。只在本机。 */
  const askAgent = remote
    ? undefined
    : (text: string) => {
        composerDrafts.set(NEW_SESSION_DRAFT_KEY, text);
        navigate('new-session');
      };

  const resourceOf = (appId: string) => appResourceOf(remote, updates, appId);
  const menuOf = (manifest: ExtensionManifest) => ({
    resource: resourceOf(manifest.id),
    onSettings: () => openInstalledDetail(manifest),
    onToggleDock: dockToggle(manifest),
    onOpenInWindow: onRail(manifest) ? () => void openAppInWindow(manifest.id) : undefined,
    onForward: host.local ? () => forwardApp(manifest) : undefined,
    autoUpdate: autoUpdateOf(manifest),
    onUninstall: removable(manifest.id) ? () => confirmUninstall(manifest) : undefined,
  });
  // 「自动更新」(owner 10-19):市场装的才有。这台机器(或资源库里那一台)的主进程记着;打开回来,它当场更新一遍。
  const autoUpdateOf = (manifest: ExtensionManifest) => {
    const on = apps!.autoUpdates(manifest.id);
    if (on === null) return undefined;
    return {
      on,
      onToggle: (next: boolean) =>
        void setAutoUpdate(host.key, manifest.id, next).catch((error: unknown) => {
          log.error('auto-update switch refused:', error);
          toast({ title: translateRef.current('apps.switchFailed'), description: messageForUser(error), tier: 'error' });
        }),
    };
  };
  // One from the extra shelf says so, and one put on every computer from there stays.
  const markOf = (id: string) => accountShelf?.mark({ kind: 'app', id, publisher: apps!.publishers[id]?.id }) ?? null;
  const removable = (id: string) => !apps!.isPreinstalled(id) && !markOf(id)?.fixed;
  const toggleOf = (manifest: ExtensionManifest) =>
    apps!.isPreinstalled(manifest.id) ? undefined : (enabled: boolean) => void switchApp(manifest, enabled);

  const marketStatus = (item: MarketListItem) => {
    const { id } = item.manifest;
    const active = operation(id);
    if (active?.phase) return { progress: pendingLabel(active.phase, translate, active.percent) };
    const state = lifecycleOf(id, item);
    if (installedById?.has(id)) return { status: translate(state?.kind === 'update' ? 'apps.updateAction' : 'apps.installedMark') };
    return { status: state?.kind === 'word' ? state.text : undefined };
  };

  const installedRows = installedRowsOf(apps, query);
  const appShelf: ShelfState = appShelfOf(shelf, debouncedQuery);
  const marketRows = marketRowsOf(shelf);

  const openInstalledDetail = (manifest: ExtensionManifest) => {
    setJustInstalled(null);
    openPage({ page: 'manage', extensionId: manifest.id });
  };
  const openShelfDetail = (item: MarketListItem) => {
    setJustInstalled(null);
    keepSubject({ manifest: item.manifest, installRef: item.ref, cloud: item.cloud });
    // Another App picked beside the list: the same step, so the way back is still to before the first.
    if (browsing) replacePage({ page: 'market', extensionId: item.manifest.id });
    else openPage({ page: 'market', extensionId: item.manifest.id });
  };
  // A link names only the App: it settles on its settings or its market page (beside the market list).
  useAppDetailRequest({
    page, deviceId: location.deviceId, ready: installed.state === 'value', host, rootRef,
    hasSubject: (appId) => subjectOf(appId) !== undefined,
    onSubject: keepSubject,
    onPage: (settled) => moveAppsLocation((here) => here.detail
      ? { ...here, tab: settled === 'market' ? 'market' : here.tab, detail: { ...here.detail, page: settled } }
      : here),
  });
  /** 设置页上的「在市场查看」:问一次市场上的那一版,返回回到设置页。 */
  const viewInMarket = async (manifest: ExtensionManifest) => {
    const item = await shelfItemFor(manifest.id);
    if (!item) {
      toast({ title: translate('apps.marketUnavailable'), tier: 'error' });
      return;
    }
    keepSubject({ manifest: item.manifest, installRef: item.ref, cloud: item.cloud });
    openPage({ page: 'market', extensionId: manifest.id });
  };
  const setTabHidden = async (manifest: ExtensionManifest, name: string, hidden: boolean) => {
    try {
      const result = await api.setTabHidden({ extensionId: manifest.id, tab: name, hidden });
      if (!result.success || !result.data) throw new Error(result.error ?? '');
      const hiddenTabs = result.data;
      installedApps.set([host.key], (list) => list && { ...list, hiddenTabs });
    } catch (error) {
      log.error('hidden tab refused:', error);
      toast({ title: translate('apps.tabHiddenFailed'), description: messageForUser(error), tier: 'error' });
    }
  };
  const clearData = (manifest: ExtensionManifest) => {
    const name = localizedManifestText(manifest, locale).name;
    showConfirm({
      title: translate('apps.manageDataConfirmTitle', { name }),
      description: translate('apps.manageDataConfirmDescription', { name }),
      confirmLabel: translate('apps.manageDataClear'),
      variant: 'destructive',
      onSuccess: () => void (async () => {
        try {
          // 它开着的页先收掉,主进程再清:清的时候不能还有页在写。
          if (host.local) await quitApp(manifest.id);
          const result = await api.clearAppData({ extensionId: manifest.id });
          if (!result.success) throw new Error(result.error ?? '');
          void appDataBytes.refresh(host.key, manifest.id);
          toast({ title: translate('apps.manageDataCleared', { name }), tier: 'success' });
        } catch (error) {
          log.error('App data not cleared:', error);
          toast({ title: translate('apps.manageDataClearFailed'), description: messageForUser(error), tier: 'error' });
        }
      })(),
    });
  };
  /** 「已停止维护 · 改用 X」按钮:回市场,把搜索框填成那个替代扩展的 id。 */
  const browseReplacement = (replacementId: string) => {
    openAppsLocation({ ...location, tab: 'market', detail: undefined, scroll: undefined });
    setQuery(replacementId);
  };

  const searchPlaceholder = forging && tab === 'experts' ? translate('forge.search') : searchPlaceholderOf(tab, translate);
  const pendingPermissionsOf = (appId: string) => pendingPermissionsIn(pendingPermissions, appId);

  if (renderInstalledApps) {
    const items: InstalledItem[] = installedRows.map((manifest) => {
      const name = localizedManifestText(manifest, locale).name;
      const state = lifecycleOf(manifest.id);
      const currentVersion = manifest.version;
      const active = operation(manifest.id);
      const target = state?.kind === 'update' ? state.version : undefined;
      const icon = apps!.appIcons[manifest.id];
      return {
        id: manifest.id,
        name,
        version: currentVersion,
        updateVersion: target,
        updateError: target && active?.result?.version === target ? active.result.error : undefined,
        busyLabel: active?.phase ? pendingLabel(active.phase, translate, active.percent) : undefined,
        icon: (size) => icon
          ? <img aria-hidden="true" alt="" src={icon} width={size} height={size} />
          : manifest.id === WORKSPACE_APP_ID ? <AppMonogram name={name} appId={manifest.id} style={{ width: size, height: size }} />
          : <AppIcon id={manifest.id} size={size} />,
        open: onOpenInstalledApp ? () => onOpenInstalledApp(manifest.id) : undefined,
        busy: !!operation(manifest.id)?.phase || !!switching[manifest.id],
        enabled: apps!.isEnabled(manifest.id),
        setEnabled: apps!.isPreinstalled(manifest.id) ? undefined : (next) => switchApp(manifest, next),
        update: state?.kind === 'update' ? async () => {
          await installFromShelf({ extensionId: manifest.id, version: state.version }, manifest.id, { singleMachine: true });
          return peekInstalledApps(host.key)?.manifests.find((entry) => entry.id === manifest.id)?.version === state.version;
        } : undefined,
        mark: markOf(manifest.id)?.label,
        remove: !removable(manifest.id) ? undefined : async () => {
          await uninstall(manifest);
          if (peekInstalledApps(host.key)?.manifests.some((entry) => entry.id === manifest.id)) throw new Error('The app was not removed');
        },
      };
    });
    // Not read yet: no rows, and the page says it is loading (`loading` below).
    if (apps) for (const entry of apps.invalid) {
      const id = entry.dirName;
      items.push({
        id,
        name: id,
        icon: () => <AppMonogram name={id} broken />,
        busy: !!operation(id)?.phase,
        remove: async () => {
          await uninstall({ id, name: id });
          if (peekInstalledApps(host.key)?.invalid.some((row) => row.dirName === id)) throw new Error('The app was not removed');
        },
      });
    }
    return renderInstalledApps(items, { loading: installed.state === 'unknown', error: installed.state === 'error' });
  }

  const search = (
    <SearchInput
      ref={searchRef}
      type="search"
      containerClassName="w-full min-w-0"
      placeholder={searchPlaceholder}
      aria-label={searchPlaceholder}
      value={place ? place.query : query}
      onChange={(event) => (place ? place.search : setQuery)(event.target.value)}
    />
  );

  const tabs = (
    <ToggleGroup
      className="gap-6 overflow-visible border-none bg-transparent"
      aria-label={translate('apps.tabMarket')}
      value={[tab]}
      onValueChange={([value]) => {
        if (value === 'agents' || value === 'market' || value === 'connectors' || value === 'skills' || value === 'experts' || value === 'computer') setTab(value);
      }}
    >
      <ToggleGroupItem value="agents" data-testid="apps-section-agents">
        <SquareTerminal className="size-4" aria-hidden />
        {translate('apps.tabAgents')}
      </ToggleGroupItem>
      <ToggleGroupItem value="market" data-testid="apps-section-market">
        <LayoutGrid className="size-4" aria-hidden />
        {translate('apps.tabApps')}
      </ToggleGroupItem>
      <ToggleGroupItem value="connectors" data-testid="apps-section-connectors">
        <Plug className="size-4" aria-hidden />
        {translate('apps.tabConnectors')}
      </ToggleGroupItem>
      <ToggleGroupItem value="skills" data-testid="apps-section-skills">
        <BookOpen className="size-4" aria-hidden />
        {translate('apps.tabSkills')}
      </ToggleGroupItem>
      <ToggleGroupItem value="experts" data-testid="apps-section-experts">
        <UserRound className="size-4" aria-hidden />
        {translate('apps.tabExperts')}
      </ToggleGroupItem>
      {computersTab && (
        <ToggleGroupItem value="computer" data-testid="apps-section-computer">
          <Cloud className="size-4" aria-hidden />
          {translate('apps.tabComputer')}
        </ToggleGroupItem>
      )}
    </ToggleGroup>
  );
  // An App's own page (its settings, its market page on its own) keeps the tabs row only: the page has its way back.
  const tabsRow = <div className="mk-bar mk-market-header">{tabs}</div>;
  // Market and Installed are the rail's first rows.
  const scope = (
    <MarketRailList label={translate('apps.tabMarket')}>
      <MarketRailRow selected={!installedPlace && !extraSelected} onSelect={() => selectScope('market')} icon={Compass} testId="apps-open-market">
        {translate('apps.tabMarket')}
      </MarketRailRow>
      {extra && <MarketRailRow selected={extraSelected} onSelect={() => selectScope('extra')} icon={Buildings} testId="apps-open-extra">
        {extra.label}
      </MarketRailRow>}
      <MarketRailRow selected={!!installedPlace} onSelect={() => selectScope('installed')} icon={Download} testId="apps-open-installed">
        {translate('apps.tabInstalled')}
      </MarketRailRow>
    </MarketRailList>
  );
  const add = extraSelected ? undefined : tab === 'connectors' && !detail ? <AddConnectorButton /> : tab === 'skills' && !installedPlace ? <AddSkillButton /> : undefined;

  const header = (aside?: ReactNode) => (
    <PageHeader sticky title={translate('apps.tabMarket')} aside={aside} />
  );

  // 云电脑是账号的,和上面看的是哪台机器的清单无关。
  if (tab === 'computer' && computersTab) {
    return (
      <div className="mk flex flex-col" data-testid="apps-computer" ref={rootRef}>
        {/* The line the other tabs have under this row (`.mk-shell > .mk-market-header`): this one has no shell. */}
        <div className="mk-bar mk-market-header border-b border-[var(--border)]">{tabs}</div>
        <Suspense fallback={null}><CloudComputerPane
          onNewAgent={(deviceId, prompt) => {
            if (prompt) composerDrafts.set(NEW_SESSION_DRAFT_KEY, prompt);
            remoteHostsStore.requestNewSession(deviceId);
            navigate('new-session');
          }}
          onOpenAgent={(agent) => openSidebarSession(agent.projectId, agent.conversationId)}
        /></Suspense>
      </div>
    );
  }

  // 别的机器此刻给不出清单、手上也没有上次的:只说那一句。页头照画 —— 换机器的选择器在页头上,❌ 让人困在这一句里。
  if (notice && installed.state !== 'value') {
    return (
      <div className="mk" data-testid="apps-store" ref={rootRef}>
        {header(location.detail && (
          <Button variant="ghost" size="sm" onClick={() => closeAppsDetail({ ...location, detail: undefined })}>{translate('common.back')}</Button>
        ))}
        <DeviceScopeNoticeLine notice={notice} onRetry={refresh} />
      </div>
    );
  }

  // ── 市场页:在清单旁边(browsing),或就在这一栏里铺开;左上「‹ App」回到清单 ──
  const productPage = (detail: Extract<AppDetail, { page: 'market' }>) => {
    const subject = productSubjectOf(marketRows, detail);
    const { manifest } = subject;
    const installedHere = installedById?.get(manifest.id);
    const item = { manifest, cloud: subject.cloud, ref: subject.installRef };
    const lifecycle = lifecycleOf(manifest.id, item);
    return (
      <AppProductPage
        // 点「类似 App」是换一个 App:整页重来,❌ 带着上一个的截图、展开的版本历史画一帧。
        key={manifest.id}
        subject={{ ...subject, installedVersion: installedHere?.version }}
        iconDataUrl={installedHere ? apps!.appIcons[installedHere.id] : undefined}
        lifecycle={lifecycle}
        pending={operation(manifest.id)?.phase}
        pendingPercent={operation(manifest.id)?.percent}
        locale={locale}
        translate={translate}
        machine={remote?.deviceLabel}
        hostKey={host.key}
        readOnly={!!notice?.readOnly}
        justInstalled={justInstalled === manifest.id && Boolean(installedHere)}
        backLabel={fromSettings ? translate('apps.appSettings') : undefined}
        onBack={() => {
          closeAppsDetail({ ...location, detail: undefined });
          setJustInstalled(null);
        }}
        onLifecycle={() => runLifecycle(manifest.id, lifecycle, item)}
        onInstallVersion={(ref) => void installFromShelf(ref, manifest.id)}
        onManage={installedHere ? () => openPage({ page: 'manage', extensionId: manifest.id }) : undefined}
        onForward={installedHere && host.local ? () => forwardApp(installedHere) : undefined}
        onAsk={askAgent}
        resource={resourceOf(manifest.id)}
        targetSummary={host.local ? <MarketDetailConfirmations><MarketAppDevices item={item} /></MarketDetailConfirmations> : undefined}
      />
    );
  };
  if (detail?.page === 'market' && !browsing) {
    return (
      <div className="mk" data-testid="apps-product" ref={rootRef}>
        {tabsRow}
        {notice && <DeviceScopeNoticeLine notice={notice} onRetry={refresh} noHeading />}
        <div className="pt-10 pb-14">{productPage(detail)}</div>
      </div>
    );
  }

  // ── App 设置页:只管装着的这一份。别处把它卸了就回清单 ──
  const managed = detail?.page === 'manage' ? installedById?.get(detail.extensionId) : undefined;
  // ❌ every switch drawn on (AP2).
  if (detail?.page === 'manage' && managed && apps && !revoked) {
    return (
      <div className="mk" data-testid="apps-manage" ref={rootRef}>
        {!detail.fromApp && tabsRow}
        {revokedReading.state === 'error' ? (
          <div className="mk-status" role="alert">
            <CircleAlert className="size-4 shrink-0" />
            <span className="min-w-0">{translate('apps.loadFailed')}</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}>{translate('apps.retry')}</Button>
          </div>
        ) : <Unknown className="h-24 w-full" />}
      </div>
    );
  }
  if (detail?.page === 'manage' && managed && apps && revoked) {
    const origin = apps.origins[managed.id];
    const inMarket = isInMarket(origin, updates, managed.id);
    const enabled = apps.isEnabled(managed.id);
    const lifecycle = lifecycleOf(managed.id);
    const result = operation(managed.id)?.result;
    const updateError = lifecycle?.kind === 'update' && result?.version === lifecycle.version ? result.error : undefined;
    const menu = menuOf(managed);
    // One gugu ships is where gugu puts it, and other Apps and every task lean on it: this page shows it and manages nothing that could break it.
    const builtIn = apps.isPreinstalled(managed.id);
    const hiddenTabs = apps.hiddenTabsOf(managed.id);
    return (
      <div className="mk" data-testid="apps-manage" ref={rootRef}>
        {!detail.fromApp && tabsRow}
        {notice && <DeviceScopeNoticeLine notice={notice} onRetry={refresh} />}
        <AppManagePage
          key={managed.id}
          manifest={managed}
          iconDataUrl={apps.appIcons[managed.id]}
          enabled={enabled}
          switching={switching[managed.id] === true}
          lifecycle={lifecycle}
          updateError={updateError}
          completedUpdate={result?.version === managed.version && !result.error ? result : undefined}
          upToDate={inMarket && managed.version === subjectOf(managed.id)?.manifest.version}
          onOpen={lifecycle?.kind === 'update' && onRail(managed) ? () => openApp(managed.id) : undefined}
          focusHeading={!!location.installed || !!previousAppsLocation()?.installed}
          pending={operation(managed.id)?.phase}
          pendingPercent={operation(managed.id)?.percent}
          locale={locale}
          translate={translate}
          machine={remote?.deviceLabel}
          api={api}
          readOnly={!!notice?.readOnly}
          backLabel={detail.fromApp ? localizedManifestText(managed, locale).name : translate((previousAppsLocation()?.installed ?? location.installed) ? 'apps.tabInstalled' : 'apps.title')}
          notice={noticeOf(updates, managed, locale)}
          origin={origin}
          mark={markOf(managed.id)?.label}
          variants={apps.variants[managed.id]}
          revoked={takenBack(revoked, managed.id)}
          hostKey={host.key}
          pendingPermissions={pendingPermissionsOf(managed.id)}
          agentStatus={agentStatus?.[managed.id]}
          permissionsNote={builtIn ? translate('apps.permissionsNoteBuiltIn') : undefined}
          disclosure={builtIn ? undefined : apps.disclosure[managed.id]}
          given={!builtIn}
          docked={apps.dock.includes(managed.id)}
          hiddenTabs={hiddenTabs}
          prompts={enabled && managed.contributes.prompts?.length ? <AppPromptsSection extensionId={managed.id} store={apps} /> : undefined}
          settingsApi={{ save: (settings) => api.setSettings({ extensionId: managed.id, settings }) }}
          autoUpdate={inMarket ? menu.autoUpdate : undefined}
          resource={menu.resource}
          onBack={() => {
            if (detail.fromApp) {
              clearPage();
              openApp(managed.id);
              return;
            }
            closeAppsDetail({ ...location, tab: 'market', detail: undefined, installed: installedPlace });
          }}
          onLifecycle={() => runLifecycle(managed.id, lifecycle)}
          onInstallVersion={inMarket ? (ref) => void installFromShelf(ref, managed.id) : undefined}
          onSwitchVariant={(name) => void switchVariant(managed, name)}
          onToggleEnabled={toggleOf(managed)}
          onToggleDock={menu.onToggleDock}
          onOpenInWindow={menu.onOpenInWindow}
          onForward={menu.onForward}
          onSetTabHidden={builtIn ? undefined : (name, hidden) => void setTabHidden(managed, name, hidden)}
          onOpenTab={remote ? undefined : (name) => { openApp(managed.id, name); }}
          onTogglePermission={builtIn ? undefined : (permission, granted) => void setPermissionGranted(managed, permission, granted)}
          onDisclosureChange={(level) => void setDisclosure(managed, level)}
          onBrowseReplacement={browseReplacement}
          onClearData={builtIn ? undefined : () => clearData(managed)}
          onViewInMarket={inMarket ? () => void viewInMarket(managed) : undefined}
          onOpenExternal={(url) => { openWebLink(url, 'app'); }}
          onUninstall={menu.onUninstall}
        />
      </div>
    );
  }

  const listing = tab !== 'experts' && !!location.installed;
  const shownTab = listing ? null : tab;
  return (
    <div className="mk" data-testid="apps-store" ref={rootRef}>
      {notice && <DeviceScopeNoticeLine notice={notice} onRetry={refresh} />}
      <MarketShell tabs={tabs} scope={scope} add={add}
        scopeLabel={extraSelected ? extra.label : translate(installedPlace ? 'apps.tabInstalled' : 'apps.tabMarket')}
        // The Installed page puts its own search here (InstalledItems); Experts search the page's list on both sides.
        search={tab === 'experts' || !installedPlace ? search : undefined}>
        <fieldset disabled={!!notice?.readOnly} className="contents">
          {listing && installedPage}

          {extraSelected && <extra.Page tab={tab === 'market' ? 'app' : SHELF_KINDS[tab]} query={query}
            installed={apps?.manifests.map(({ id, version }) => ({ id, version }))}
            openAgent={onOpenAgentDetail}
            useExpert={(marketId, prompt) => {
              const reading = expertCatalog.peek();
              const expert = reading.state === 'value' ? reading.value.experts.find((row) => row.marketId === marketId) : undefined;
              if (expert) takeExpert(expert, prompt);
            }}
            install={async listing => {
              const answer = await rpc.extensions.installShelfApp({ listing, automatic: false });
              if (answer === 'confirmed') await refresh();
              return answer;
            }} />}

          {shownTab === 'skills' && !extraSelected && <SkillMarket selected={skillId}
            onOpen={(id) => (skillId ? replacePage : openPage)({ page: 'skill', extensionId: id })} onBack={() => closeAppsDetail({ ...location, detail: undefined })} />}

          {shownTab === 'connectors' && !extraSelected && <ConnectorMarketPage />}

          {shownTab === 'experts' && !extraSelected && (
            <ExpertMarket query={query} installedOnly={!!installedPlace} onUse={takeExpert}
              forging={forging} onForge={(next) => { if (!next !== !forging) setQuery(''); setForging(next); }} />
          )}

          {shownTab === 'agents' && !extraSelected && onOpenAgentDetail && (
            <div className="pb-14" data-testid="agent-market-panel">
              {machineOffline ? (
                <div className="mk-status" role="status">{translate('apps.marketOfflineUnreachable')}</div>
              ) : (
                <AgentMarketContent
                  query={query}
                  category={agentCategory}
                  onCategoryChange={setAgentCategory}
                  onOpenAgentDetail={onOpenAgentDetail}
                />
              )}
            </div>
          )}

          {shownTab === 'market' && !extraSelected && (
            <div className="pb-14 mk-browse" data-testid="apps-market-panel" data-browsing={browsing ? '' : undefined}>
              <div className="mk-browse-list">
                {/* 那台机器此刻连不上:清单问不了(问了只会挂满超时),照实说,❌ 一直转骨架。 */}
                {/* 那台机器连不上时只有这一句:下面读清单的几种结果(转圈、出错、连不上下载站)都不画,❌ 两条「连不上」叠在一起。 */}
                {machineOffline ? (
                  <div className="mk-status" role="status" data-testid="app-market-offline">
                    <span>{translate('apps.marketOfflineUnreachable')}</span>
                  </div>
                ) : null}
                {!machineOffline && appShelf.status === 'loading' && (
                  <div className="mk-sec">
                    <AwaitingNetwork><ShelfSkeleton label={translate('apps.loading')} /></AwaitingNetwork>
                  </div>
                )}

                {!machineOffline && (appShelf.status === 'error' || shownFailure) && (
                  <div className="mk-status" role="alert" data-testid={shownFailure instanceof MarketUnreachable ? 'app-market-offline' : undefined}>
                    <CircleAlert className="size-4 shrink-0" />
                    <span className="min-w-0">{translate(shownFailure instanceof MarketUnreachable ? 'apps.marketOfflineUnreachable' : 'apps.marketUnavailable')}</span>
                    <Button type="button" variant="ghost" size="sm" onClick={retryShelf}>
                      {translate('apps.retry')}
                    </Button>
                  </div>
                )}

                {!machineOffline && appShelf.status === 'ready' && (
                  <DesktopAppMarket
                    shelf={appShelf}
                    scores={rankingReading.state === 'value' ? rankingReading.value : null}
                    query={appShelf.query}
                    category={chip}
                    onCategoryChange={setChip}
                    statusOf={marketStatus}
                    onOpen={openShelfDetail}
                    resourceOf={resourceOf}
                    sentinelRef={sentinelRef}
                    stale={marketStale ? translate('apps.marketStale', { time: marketStaleTime(marketStale, locale) }) : null}
                    selectedId={browsing?.subject.manifest.id}
                  />
                )}
              </div>
              {browsing && <div className="mk-browse-page" data-testid="apps-product">{productPage(browsing)}</div>}
            </div>
          )}

        </fieldset>
      </MarketShell>
    </div>
  );
});

const SHELF_KINDS = { agents: 'agent', connectors: 'connector', skills: 'skill', experts: 'expert' } as const;
