import { machineArg } from './history-machine-arg';
import { devicesModel } from '@/store/devicesCache';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { MachineConnectionEmpty, MachineConnectionNotice } from '@/components/connection/MachineConnectionNotice';
import { machineUnavailableReason, TOO_OLD_CODES } from '@renderer/features/remote-hosts/connection-status';
import { remoteErrorCode } from '@renderer/features/remote-hosts/remote-failure-copy';
import { isImeComposing } from '@/lib/ime';
import { messageForUser } from '@/lib/userFacingError';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useGrowingList } from '@gugu/session-ui/react/growing-list';
import { ChevronDown, Folder, ListFilter, Monitor } from '@/lib/icons';
import { useRecordRestore } from '@/lib/messages/restoredAgents';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { useConfirm, useSurfaceModal } from '@renderer/lib/modal/modal-surface';
import { restoreArchivedSession } from '@renderer/features/sessions/restore-session-flow';
import { isImplicitSessionHomeProject, isWorkspaceProject } from '@renderer/features/sessions/session-home-project-constants';
import { getProjectManagerStore } from '@renderer/features/projects/stores/project-selectors';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useWakeCloudOnce } from '@renderer/features/remote-hosts/use-wake-cloud-once';
import {
  describeImportFailure,
  importDeviceChoices,
} from '@renderer/features/session-import/import-device';
import { countOutcomes, runImport, type ImportOutcome } from '@renderer/features/session-import/import-runner';
import { LOCAL_IMPORT_DEVICE, resolveImportSource, type SessionImportSource } from '@renderer/features/session-import/import-source';
import { ImportSummary } from '@renderer/features/session-import/import-summary';
import { shortenPath } from '@renderer/features/session-import/session-row';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { toast } from '@renderer/lib/hooks/use-toast';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { openLink } from '@/lib/guguLinks';
import { Button } from '@renderer/lib/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/lib/ui/dropdown-menu';
import { MenuRowName, MenuSearch, searchableMenuClassName, useMenuSearch } from '@/components/ui/Menu';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import type { SessionMessageKey, SessionMessageLookupKey } from '@renderer/localization/messages';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { cn } from '@renderer/utils/utils';
import {
  SESSION_HISTORY_SOURCES,
  SESSION_HOME_SECTION_KEY,
  compareSessionHistoryRows,
  matchesSessionHistoryFilters,
  type SessionHistoryGuguRef,
  type SessionHistorySort,
  type SessionHistorySource,
  type SessionHistoryStatus,
} from '@shared/core/session-history/session-history';
import type { LocalSessionRow } from '@shared/core/session-import/session-import';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { codexClaimsChanged } from '@shared/core/session-import/codex-tasks';
import {
  buildSections,
  digestEntry,
  entryOf,
  keepDrawnOrder,
  mergeSorted,
  type HistoryEntry,
  type HistorySection,
  type SectionKeyed,
  type SectionRef,
} from './history-sections';
import {
  activeCursor,
  baseName,
  countHiddenBySection,
  countSectionLabels,
  directoryPageStatus,
  findIdHit,
  indexingProgress,
  reachableMachines,
  sectionsSpanMachines,
  sessionCount,
} from './session-history-derive';
import { STATUS_MESSAGE_KEY, SessionHistoryRow, historyOptionId, sourceLabel } from './session-history-row';
import { SessionHistoryBulkBar } from './session-history-bulk-bar';
import { HistoryCheckbox } from './history-checkbox';
import { HistoryTimeFilterButton, timeFilterLabel } from './history-time-filter';
import {
  cutoffClock,
  sectionCheck,
  selectedInSection,
  timeCutoff,
  toSelected,
  selectableEntry,
  type HistoryTimeFilter,
  type SelectedSession,
} from './history-selection';
import { useHistoryBulk, useHistoryJobKind } from './use-history-bulk';
import { useSessionHistoryDirectories, useSessionHistorySelectableTotal } from './use-session-history';
import { useStableHandler } from '@/hooks/useStableHandler';
import { Illustration } from '@/components/ui/Illustration';
import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import { ReadFailed } from '@/components/ui/ReadFailed';

// spec session-page「会话历史」(#6083),「恢复 / 导入智能体」弹窗的正文。
// 两个分段:恢复 = 咕咕自己的智能体(默认只看已归档,可改全部 / 活跃);导入 = 本机引擎磁盘上还没导入的会话。
// 一项目一节,默认收起,点开才带回头一页(SECTION_PAGE),节尾「再加载」;只画看得见的节头和行(虚拟列表)。
// 列表滚到底自动多要一批目录(❌ 翻页)。筛、排、聚合、截断都是各台主进程做完的(list-session-history);
// 这里只把各台排好的列表按同一个排序键归并(history-sections.ts),❌ 自己重排。
//
// 项目与机器解耦(§5):一页列全部机器,一个账号项目一节(同一项目在几台机器上的任务进同一节),机器只是行上的标记
// 和一个可选筛选。问得到的机器并行读;离线的用心跳摘要顶上(≤50 条),行标离线,节尾写哪台离线。
// 行动作都作用在**这一行所在的机器**上 —— 会话归原件所在的机器,❌ 原件跨机器搬。

/** 'all' = 这一样不筛。 */
type SourceFilter = SessionHistorySource | 'all';
type StatusFilter = SessionHistoryStatus | 'all';
export type RestoreImportTab = 'restore' | 'import';
/** 每个分段停在哪:换分段即回到它,之后由筛选菜单改。 */
const TAB_FILTERS = {
  restore: { source: 'gugu', status: 'archived' },
  import: { source: 'all', status: 'not-imported' },
} as const satisfies Record<RestoreImportTab, { source: SourceFilter; status: StatusFilter }>;
const RESTORE_STATUSES = ['archived', 'all', 'active'] as const;
const IMPORT_SOURCES = ['all', ...SESSION_HISTORY_SOURCES.filter((source) => source !== 'gugu')] as const;

/** 滚到底一次多要这么多目录(每台机器)。 */
const BATCH_SIZE = 50;
/**
 * 一节展开后先露几条、「再加载」每次多几条(owner 2026-11-27 00:59「几百条在这儿不成超长串了」:各节默认收起,
 * 点节头才展开,先带回 20 条,节底「再加载 20 条（还有 N 条没展开）」)。随目录页每节也只带回这么多:
 * 点开当场就有,❌ 一次把每节上百条都拉进渲染进程(主人 2026-09-25)。
 */
const SECTION_PAGE = 20;
/** 节头勾选 / 「选中筛选出的全部」要拿到范围里的每一行(含没展开的):一次要够。 */
const ALL_ROWS = 100_000;
/** 节头最多画几个 agent 图标:再多就成了一排噪音。 */
const SECTION_AGENT_ICONS = 3;
/**
 * 冷进页(这几台在这套筛选下还没读过)时,等所有问得到的机器的第一页最多这么久再一起画,❌ 先画先到的那台、
 * 第二台一到整页重排(owner 2026-11-24)。gpu 实测(远端经 50ms 单程、76 KB/s 的链路)远端第一页约 430ms 到,
 * 留一倍多的余量;再慢的那台不再拦着别的机器,它的行到了按「已画的节不动」并进来。读过的走 replica,首帧就有,不等。
 */
const FIRST_DRAW_WAIT_MS = 1000;

const SORT_KEY: Record<SessionHistorySort, SessionMessageKey> = {
  updated: 'sessionHistory.sortUpdated',
  lastPrompt: 'sessionHistory.sortLastPrompt',
  title: 'sessionHistory.sortTitle',
  added: 'sessionHistory.sortAdded',
};
/** 排序档照模板「排序方式」三档的顺序:更新时间 / 创建时间 / 按字母顺序。 */
const SORT_OPTIONS: readonly SessionHistorySort[] = ['updated', 'added', 'title'];

/** 「再加载」带回的那一节(在线那几台的):按节 key 存,换筛选即清。`matched` 是那几台给的这一节总数。 */
type SectionPage = { rows: HistoryEntry[]; matched: number };

/** 虚拟列表里的一项:节头、一条会话、节内正在取、节尾「再加载」。 */
type ListItem = { key: string; section: HistorySection } & (
  | { kind: 'head' }
  | { kind: 'row'; row: HistoryEntry; first: boolean; last: boolean }
  | { kind: 'loading' }
  | { kind: 'more'; notShown: number }
);
const ITEM_HEIGHT: Record<ListItem['kind'], number> = { head: 48, row: 60, loading: 60, more: 40 };

// observer:名下机器上线 / 离线 / 改名、项目行变了时列表跟着变。
export default observer(function RestoreImportPanel({ onLeave, initialTab = 'restore', onTabChange, onBusyChange }: {
  onBusyChange?: (busy: boolean) => void;
  initialTab?: RestoreImportTab;
  onTabChange?: (tab: RestoreImportTab) => void;
  /** 要进某条会话了:弹窗在这一刻关掉。 */
  onLeave: () => void;
}) {
  const { translate, locale } = useSessionMessages();
  useEffect(() => remoteHostsStore.start(), []);
  const choices = importDeviceChoices(
    translate('session.deviceLocal'),
    [...remoteHostsStore.hosts.values()].map(({ device }) => device),
    (id) => remoteHostsStore.connectionState(id) === 'reconnecting'
  );
  const labelOf = (machine: string) => choices.find((choice) => choice.id === machine)?.label ?? machine;
  const isOffline = (id: string) => remoteHostsStore.connectionState(id) === 'offline'
    && remoteHostsStore.device(id)?.signInExpiredAt === undefined;
  const machineSearch = useMenuSearch([...choices].sort((a, b) => Number(isOffline(a.id)) - Number(isOffline(b.id))), (choice) => choice.label);
  /** 机器筛选:null = 全部机器。选的那台不在名下了 = 回到全部。 */
  const [pickedMachine, setPickedMachine] = useState<string | null>(null);
  const filterChoice = choices.find((choice) => choice.id === pickedMachine) ?? null;
  const machineFilter = filterChoice?.id ?? null;
  // #7199 筛到一台睡着的云电脑 = 要看它上面的会话:叫醒它(每次选中一次),醒了它的行自己出来。
  useWakeCloudOnce(machineFilter, filterChoice ? (filterChoice.cloudComputer === 'asleep' ? 'asleep' : 'other') : null);
  const inView = filterChoice ? [filterChoice] : choices;
  // 问得到的才去问(离线、没醒的只会挂满超时);问不到的读心跳摘要。
  const { reachable, unreachable } = reachableMachines(inView, choices);
  const describe = (error: unknown, kind: 'list' | 'preview' | 'import', machine: string) =>
    describeImportFailure(error, { isLocal: machine === LOCAL_IMPORT_DEVICE }, labelOf(machine), kind, translate);
  const [tab, setTab] = useState<RestoreImportTab>(initialTab);
  const [source, setSource] = useState<SourceFilter>(TAB_FILTERS[initialTab].source);
  const [status, setStatus] = useState<StatusFilter>(TAB_FILTERS[initialTab].status);
  const changeTab = (next: RestoreImportTab) => {
    setTab(next);
    onTabChange?.(next);
    setSource(TAB_FILTERS[next].source);
    setStatus(TAB_FILTERS[next].status);
  };
  const [sort, setSort] = useState<SessionHistorySort>('updated');
  const [rawQuery, setRawQuery] = useState('');
  const query = useDebounce(rawQuery, 200);
  // 筛选栏「时间」:最后更新在那之前。截止时刻在选定那一刻定下(按分钟取整),同一套筛选一直是同一个请求。
  const [timeFilter, setTimeFilter] = useState<HistoryTimeFilter>({ kind: 'any' });
  const [before, setBefore] = useState<number | undefined>(undefined);
  const changeTime = (next: HistoryTimeFilter) => {
    setTimeFilter(next);
    setBefore(timeCutoff(next, cutoffClock(Date.now())));
  };
  const timeLabel = timeFilterLabel(timeFilter, translate, locale);
  const [limit, setLimit] = useState(BATCH_SIZE);
  /** 展开着的节各露几条(默认 SECTION_PAGE,「再加载」每次加一页)。 */
  const [sectionLimits, setSectionLimits] = useState<Readonly<Record<string, number>>>({});
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sectionPages, setSectionPages] = useState<Readonly<Record<string, SectionPage>>>({});
  /** 展开着的节(默认全部收起,点节头展开)。 */
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set());
  const openSectionsRef = useRef(openSections);
  openSectionsRef.current = openSections;
  const [loadingSections, setLoadingSections] = useState<ReadonlySet<string>>(() => new Set());
  /** 换筛选 / 刷新就换一代:上一代还在路上的那批回来时直接丢掉,❌ 写进新筛选的节里。 */
  const sectionGeneration = useRef(0);
  /** 这一代里要更多时出过错的节:不自动再要(否则每画一次重试一次);换筛选 / 刷新就放掉。 */
  const failedSections = useRef(new Set<string>());
  const [isImporting, setIsImporting] = useState(false);
  const [importedCount, setImportedCount] = useState(0);
  const [outcomes, setOutcomes] = useState<ImportOutcome[] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [listTop, setListTop] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const recordRestore = useRecordRestore();
  const confirm = useConfirm();
  const confirmDelete = useSurfaceModal('permanentDeleteSessionsModal');
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => !!element && !!rootRef.current?.contains(element),
    getCommands: () => [{ id: 'app.find', execute: () => searchRef.current?.focus() }],
  });

  const moreRef = useRef<HTMLDivElement>(null);
  const [firstDrawWaitOver, setFirstDrawWaitOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setFirstDrawWaitOver(true), FIRST_DRAW_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  /** 这一次进页画出来的节的先后(keepDrawnOrder);换筛选就重新按排序来。 */
  const drawnOrder = useRef<readonly string[]>([]);

  // 换任何筛选条件都从头要一批、收起详情。
  useEffect(() => {
    drawnOrder.current = [];
    setLimit(BATCH_SIZE);
    setExpandedKey(null);
    sectionGeneration.current += 1;
    setSectionPages({});
    // 展开着的节照旧展开(第 2 稿:换筛选不收起人点开的节);各节露的条数回到一页。
    setSectionLimits({});
    setLoadingSections(new Set());
    failedSections.current.clear();
  }, [source, status, sort, query, machineFilter, before]);

  const filters = {
    source: source === 'all' ? undefined : source,
    status: status === 'all' ? undefined : status,
    query,
    sort,
    before,
  };
  // 批量操作(设计稿第 2 稿):选择、收起正在删的行、跑批量。它要的几样(节名、节里几条活跃、重读)在下面才算得出,经 viewRef 取。
  const viewRef = useRef<{
    sectionLabel: (key: string) => string;
    sectionActive: (key: string) => number;
    refresh: () => Promise<void> | void;
    topUp: (gone: readonly SelectedSession[]) => void;
  }>({ sectionLabel: (key) => key, sectionActive: () => 0, refresh: () => undefined, topUp: () => undefined });
  const bulk = useHistoryBulk({
    translate,
    labelOf,
    isOnline: (machine) => machine === LOCAL_IMPORT_DEVICE || (choices.find((choice) => choice.id === machine)?.isOnline ?? false),
    refresh: () => viewRef.current.refresh(),
    sectionLabel: (key) => viewRef.current.sectionLabel(key),
    sectionActive: (key) => viewRef.current.sectionActive(key),
    timeLabel,
    onHidden: (gone) => viewRef.current.topUp(gone),
    onImport: (rows) => void importRows(rows.flatMap((row) => row.local ? [{ machine: row.machine, local: row.local }] : [])),
    confirm,
    confirmDelete,
    onRestored: recordRestore,
  });
  // 改筛选会清空选择(免得选着看不见的,第 2 稿「退出」)。
  const clearSelection = bulk.clear;
  useEffect(() => clearSelection(), [source, status, sort, query, machineFilter, before, clearSelection]);

  // 滚动加载 = 同一个请求把 limit 放大(主进程排好序再截,前面那截与上一批逐条相同),❌ 渲染侧拼多页。
  const { byMachine, refresh, retryMachines } = useSessionHistoryDirectories(
    { ...filters, limit, sessionsPerDirectory: SECTION_PAGE },
    reachable
  );

  // 一节 = 主进程给的节 key:任务那一节;别的按「机器 · 目录」各一节。
  const homeRef: SectionRef = { key: SESSION_HOME_SECTION_KEY, label: translate('sessionHistory.taskHomeSection'), path: null, machine: null };
  const sectionOf = (machine: string, keyed: SectionKeyed): SectionRef => {
    if (keyed.key === SESSION_HOME_SECTION_KEY) return homeRef;
    return {
      key: `dir:${machine}:${keyed.directory ?? ''}`,
      label: keyed.directory ? baseName(keyed.directory) : translate('sessionHistory.noDirectory'),
      path: keyed.directory,
      machine,
    };
  };
  // 离线机器的摘要行主进程看不到:按它自己的本地项目,给出与主进程同一口径的节 key。
  const projects = getProjectManagerStore().projects;
  const keyOfEntry = (entry: HistoryEntry): SectionKeyed => {
    const projectId = entry.gugu?.projectId;
    const store = projectId ? projects.get(projectId) : undefined;
    if (projectId && (isImplicitSessionHomeProject({ id: projectId }) || (store && isWorkspaceProject(store)))) {
      return { key: SESSION_HOME_SECTION_KEY, directory: SESSION_HOME_SECTION_KEY, projectName: null };
    }
    return { key: entry.directory ?? '', directory: entry.directory, projectName: null };
  };
  const offlineEntries = unreachable
    .flatMap((machine) => remoteHostsStore.sessionsOf(machine).sessions.map((session) => digestEntry(machine, session)))
    .filter((entry) => matchesSessionHistoryFilters(entry, filters));
  const states = reachable.map((machine) => byMachine[machine]);
  const readingMachines = reachable.filter((machine) => !byMachine[machine] || byMachine[machine].isLoading);
  const holdFirstDraw = readingMachines.length > 0 && !firstDrawWaitOver;
  const built = buildSections({
    sort,
    pages: reachable.flatMap((machine) => {
      const page = byMachine[machine]?.page;
      return page ? [{ machine, rows: page.rows }] : [];
    }),
    offline: offlineEntries,
    keyOfEntry,
    sectionOf,
  });
  const sections = keepDrawnOrder(built, drawnOrder.current);
  // 上一套筛选的页(新的还没到)不记先后:新的一到照它自己的排序画。
  if (!holdFirstDraw && !states.some((state) => state?.isPrevious)) drawnOrder.current = sections.map((section) => section.key);
  // 只有一台机器的行时不标机器(与侧栏「跟上面那一行比」同一个道理:全是一台就不用说)。
  const spansMachines = sectionsSpanMachines(sections);

  const compareRows = compareSessionHistoryRows(sort);
  // 搜索词就是某条的 session id 前缀 → 那条就是用户要找的:它那一节自己展开,光标落在它身上并上色。
  // 换了分段 / 筛选、这台的新页还没到:画着的是上一套的行,只展示 —— 点不了,光标、回车、⌘A 也不落在上面。
  const staleMachines = new Set(reachable.filter((machine) => byMachine[machine]?.isPrevious));
  const { idHit, idHitSection } = findIdHit(sections, query, staleMachines);
  const isSectionOpen = (section: HistorySection) => openSections.has(section.key) || section.key === idHitSection;
  // 收起的行(等着删、正在删)按节记数:节头的数照它减,节里不画它们。
  const hiddenBySection = countHiddenBySection(bulk);
  const hiddenIn = (section: HistorySection) => {
    const counts = hiddenBySection.get(section.key);
    return counts ? counts.active + counts.archived : 0;
  };
  const sectionLimit = (section: HistorySection) => sectionLimits[section.key] ?? SECTION_PAGE;
  // 一节手上有的行:要来过更多的就用那一批(它的头一截与目录页带回的逐条相同 —— 同一个排序,主进程排好再截),
  // 否则是随目录页带回的头一页。离线那几台的行一直在(就那么些)。
  const loadedSessions = (section: HistorySection) =>
    mergeSorted([sectionPages[section.key]?.rows ?? section.preview, section.offline], compareRows).filter((row) => !bulk.hidden.has(row.key));
  // 收起的节不画行;展开的露 sectionLimit 条。
  const sectionSessions = (section: HistorySection) =>
    isSectionOpen(section) ? loadedSessions(section).slice(0, sectionLimit(section)) : [];
  const sectionHasMore = (section: HistorySection) => {
    const page = sectionPages[section.key];
    return page ? page.rows.length < page.matched : section.preview.length < section.onlineCount;
  };
  /** 这一节在当前筛选下能勾的有几条(离线机器的摘要行勾不了;收起的不算)。 */
  const sectionSelectable = (section: HistorySection) =>
    Math.max(0, sessionCount(section) - section.offline.length - hiddenIn(section));
  // 眼前的会话行(所有节拼起来):键盘光标与 session id 命中都对着它们。
  // 整节的行都收起了(等着删、正在删)的节不画(第 2 稿:删掉的行当场离开列表);全收起了就是空态(「已归档里没有会话」)。
  const shownSections = sections.filter((section) => !(hiddenIn(section) > 0 && sessionCount(section) - hiddenIn(section) <= 0));
  const isStale = (item: ListItem) => item.kind === 'row'
    ? staleMachines.has(item.row.machine)
    : item.section.members.some(({ machine }) => staleMachines.has(machine));
  // A query still being typed or a first page still behind the spinner has no keyboard targets.
  const rows = rawQuery !== query || holdFirstDraw
    ? []
    : shownSections.flatMap(sectionSessions).filter((row) => !staleMachines.has(row.machine));
  const selecting = bulk.selection.rows.size > 0;
  /** 眼前展开着、能勾的行(按画出来的先后):Shift 区间与 ⌘A 都对着它们。 */
  const visibleSelectable: SelectedSession[] = sections.flatMap((section) =>
    sectionSessions(section).flatMap((row) => {
      const picked = bulk.busyKeys.has(row.key) || staleMachines.has(row.machine) ? null : toSelected(row, section.key);
      return picked ? [picked] : [];
    })
  );
  const { isLoading, isIndexing, loaded, hasMore } = directoryPageStatus(states);
  const failed = reachable.filter(machine => byMachine[machine]?.error);
  const cachedMachines = new Set(offlineEntries.map(entry => entry.machine));
  const machineIssues = [...unreachable, ...failed].filter(id => id !== LOCAL_IMPORT_DEVICE).flatMap(id => {
    const state = remoteHostsStore.connectionState(id);
    if (state === 'waking' || state === 'asleep') return [];
    const code = remoteErrorCode(byMachine[id]?.cause);
    const device = remoteHostsStore.device(id);
    const detail = code && (TOO_OLD_CODES.has(code) || code === 'import_unavailable')
      ? describe(byMachine[id]?.cause, 'list', id)
      : state && state !== 'offline' && state !== 'reconnecting' && state !== 'connected' && state !== 'connecting'
        ? machineUnavailableReason(state, labelOf(id), translate, undefined, device?.signInExpiredAt)
        : device?.signInExpiredAt && state === 'offline'
          ? machineUnavailableReason(state, labelOf(id), translate, undefined, device.signInExpiredAt)
          : undefined;
    return [{ id, name: labelOf(id), offline: isOffline(id), cached: cachedMachines.has(id) || Boolean(byMachine[id]?.page), detail }];
  });
  const localFailed = failed.includes(LOCAL_IMPORT_DEVICE);
  const allUnavailable = machineIssues.length > 0 && shownSections.length === 0 && !isLoading && !states.some(state => state?.page);
  async function retryHistoryIssues(ids: readonly string[]) {
    const reread = new Set(reachable);
    if (ids.some(id => !reread.has(id))) {
      const devices = await devicesModel.reread();
      for (const device of devices) if (device.is_online) reread.add(device.device_id);
    }
    await retryMachines(ids.filter(id => reread.has(id)));
    return ids.every(id => reread.has(id));
  }
  // activeKey 只记「用户点过哪条」,真正生效的光标在渲染时算:列表一变(换筛选、翻页、索引补进来一批),
  // 原来那条可能已经不在列表里,直接回落到第一条。❌ 用 effect 纠正 —— 那多一帧,而那一帧里动作指着一条
  // 已经不在列表里的会话。
  const { active, activeIndex, highlightedKey } = activeCursor(rows, activeKey, idHit);

  // 列表末尾的哨兵进了视口就多要一批。limit 只增不减,上一批没回来时 loaded 不变 ⇒ 同一个 limit,不会连环触发。
  // ❌ 等所有机器都读完再放行:一台慢机器还没回第一页,别的机器已经带回的那些就滚不下去。
  useEffect(() => {
    const node = moreRef.current;
    if (!node || !hasMore) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((n) => Math.max(n, loaded + BATCH_SIZE));
    }, { root: scroller });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loaded, scroller]);

  const items: ListItem[] = shownSections.flatMap((section): ListItem[] => {
    const head: ListItem = { kind: 'head', key: `head:${section.key}`, section };
    if (!isSectionOpen(section)) return [head];
    const sectionRows = sectionSessions(section);
    const notShown = Math.max(0, sessionCount(section) - hiddenIn(section) - sectionRows.length);
    const list: ListItem[] = sectionRows.map((row, index) => ({
      kind: 'row', key: `row:${row.key}`, section, row, first: index === 0, last: index === sectionRows.length - 1,
    }));
    if (sectionRows.length === 0 && (loadingSections.has(section.key) || (notShown > 0 && !sectionPages[section.key]))) list.push({ kind: 'loading', key: `loading:${section.key}`, section });
    else if (notShown > 0) list.push({ kind: 'more', key: `more:${section.key}`, section, notShown });
    return [head, ...list];
  });
  const virtualizer = useGrowingList({
    count: items.length,
    scroller,
    estimateSize: (index) => ITEM_HEIGHT[items[index]!.kind],
    getKey: (index) => items[index]!.key,
    scrollMargin: listTop,
    overscan: 6,
  });
  // 列表上面那几条提示出没出现决定它从哪儿开始。
  useLayoutEffect(() => {
    const top = listRef.current?.offsetTop ?? 0;
    if (top !== listTop) setListTop(top);
  });

  // 点过 / 键盘走到 / 搜 id 命中的那一条换了才滚进视野 —— 按 key 认,❌ 按行对象:每一轮刷新行对象都是新的,
  // 按对象认会把人正在往下翻的列表拽回去。
  useEffect(() => {
    if (!highlightedKey) return;
    const index = items.findIndex((item) => item.kind === 'row' && item.row.key === highlightedKey);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'auto' });
  }, [highlightedKey]);

  // 重读:展开着的节照旧展开(❌ 每恢复一条就把人展开的节全收起);要来过更多的那几节按手上的条数原地重要一遍
  // (删掉的那几条由下面的顶上),❌ 扔掉退回头一页。
  const sectionPagesRef = useRef(sectionPages);
  sectionPagesRef.current = sectionPages;
  const inFlightSections = useRef(new Set<string>());
  const sectionsRef = useRef<readonly HistorySection[]>([]);
  const loadSectionRef = useRef<(section: HistorySection, want: number) => void>(() => undefined);
  const refreshAll = useCallback(() => {
    sectionGeneration.current += 1;
    failedSections.current.clear();
    inFlightSections.current.clear();
    setLoadingSections(new Set());
    const reread = refresh();
    for (const [key, page] of Object.entries(sectionPagesRef.current)) {
      const section = sectionsRef.current.find((candidate) => candidate.key === key);
      if (section) loadSectionRef.current(section, page.rows.length);
    }
    return reread;
  }, [refresh]);

  // 归档 / 恢复不只发生在这个面板里:侧栏、⋯ 菜单、键盘连按两次、手机、agent 的 session_archive 都走那台机器上
  // 同一个 archiveSession / restoreSession,它每收一条、放回一条都发一次带 archivedAt 的 session:changed。
  // 面板开着时跟着它重拉(每台问得到的机器各订一条);面板自己的「恢复」也靠这一条刷新(#6956)。❌ 轮询、❌ 定时刷新:
  // 没有这一条时,手机归档的那一行 10 秒后还写着 Open,点下去等满超时才报「打不开」。
  const reachableKey = reachable.join('\n');
  useEffect(() => {
    const offs = (reachableKey ? reachableKey.split('\n') : []).flatMap((machine) => [
      onMachineEvent(machineArg(machine), codexClaimsChanged, () => { void refreshAll(); }),
      onMachineEvent(machineArg(machine), sessionChangedChannel, ({ changes }) => {
        // 批量在跑时每收一条都来一次:由批量自己每批重读一次,❌ 跟着事件重读几百次。
        if ('archivedAt' in changes && !bulk.isBusy()) void refreshAll();
      }),
    ]);
    return () => offs.forEach((off) => off());
  }, [reachableKey, refreshAll]);

  // 小窗滚到底:按这一节再要一批 —— 这一节在每台在线机器上的每个目录各要一份(同一套筛选,limit 放大;走本机索引的
  // 缓存 —— 目录页那几轮已经把它补新了),归并后截到同一个长度。同一节同时只要一批;回来的比手上的还少(索引在两次
  // 之间变了)就按回来的为准,❌ 拼两份。
  const loadMoreInSection = useCallback(
    (section: HistorySection, want: number) => {
      if (inFlightSections.current.has(section.key)) return;
      const generation = sectionGeneration.current;
      inFlightSections.current.add(section.key);
      setLoadingSections((current) => new Set(current).add(section.key));
      const settle = () => {
        inFlightSections.current.delete(section.key);
        setLoadingSections((current) => {
          const next = new Set(current);
          next.delete(section.key);
          return next;
        });
      };
      Promise.all(
        section.members.map(({ machine, directory }) =>
          rpcOn(machineArg(machine))
            .sessionHistory.list({
              source: source === 'all' ? undefined : source,
              status: status === 'all' ? undefined : status,
              query: query.trim() || undefined,
              sort,
              before,
              directory,
              limit: want,
              mode: 'cached',
            })
            .then((page) => ({ rows: page.rows.map((row) => entryOf(machine, row)), matched: page.matched }))
        )
      )
        .then((pages) => {
          if (generation !== sectionGeneration.current) return;
          // 在路上时这一节被收起了:这批不要了,❌ 攥在内存里。
          if (!openSectionsRef.current.has(section.key) && section.key !== idHitSectionRef.current) return;
          const merged = mergeSorted(pages.map((page) => page.rows), compareSessionHistoryRows(sort)).slice(0, want);
          // 回来的不够要的 ⇒ 这一节已经到底(以回来的条数为准,索引在两次之间变了也不会一直要)。
          const total = pages.reduce((sum, page) => sum + page.matched, 0);
          const matched = merged.length < want ? merged.length : total;
          setSectionPages((current) => ({ ...current, [section.key]: { rows: merged, matched } }));
        })
        .catch((error: unknown) => {
          if (generation !== sectionGeneration.current) return;
          log.error('load more sessions in a section failed', { key: section.key, error: String(error) });
          failedSections.current.add(section.key);
          setActionError(messageForUser(error));
        })
        .finally(settle);
    },
    [source, status, query, sort, before]
  );
  loadSectionRef.current = loadMoreInSection;

  const idHitSectionRef = useRef<string | null>(null);
  idHitSectionRef.current = idHitSection;
  /**
   * 一节要露 `show` 条:手上的(含收起着等删的那几条 —— 它们还在主进程那边)不够就按这一节再要。只在点的那一刻叫
   * (「再加载」、删掉几条后补位、刷新后重要),❌ 每画一次检查一遍。
   */
  const ensureSectionRows = (section: HistorySection, show: number, extraHidden = 0) => {
    if (failedSections.current.has(section.key)) return;
    const have = (sectionPages[section.key]?.rows ?? section.preview).length;
    const want = show + hiddenIn(section) + extraHidden;
    if (have < want && sectionHasMore(section)) loadMoreInSection(section, want);
  };

  // 点节头:展开 / 收起。收起时多要来的那些行与「再加载」的条数一并扔掉(再展开从头一页起)。
  const toggleSection = (section: HistorySection) => {
    const next = new Set(openSectionsRef.current);
    if (next.has(section.key)) {
      next.delete(section.key);
      setSectionPages((current) => {
        const { [section.key]: _dropped, ...rest } = current;
        return rest;
      });
      setSectionLimits((current) => {
        const { [section.key]: _dropped, ...rest } = current;
        return rest;
      });
    } else next.add(section.key);
    openSectionsRef.current = next;
    setOpenSections(next);
  };
  const loadMoreRows = (section: HistorySection) => {
    const next = sectionLimit(section) + SECTION_PAGE;
    setSectionLimits((current) => ({ ...current, [section.key]: next }));
    ensureSectionRows(section, next);
  };
  // 刚收起了几行(等着删):展开着的节由下面的顶上来,露的条数不变。
  const topUpAfterHide = (gone: readonly SelectedSession[]) => {
    const goneBySection = new Map<string, number>();
    for (const row of gone) goneBySection.set(row.sectionKey, (goneBySection.get(row.sectionKey) ?? 0) + 1);
    for (const section of sections) {
      const count = goneBySection.get(section.key);
      if (count && isSectionOpen(section)) ensureSectionRows(section, sectionLimit(section), count);
    }
  };

  // ── 批量的范围:节头勾选(整节,含没展开的)、「选中筛选出的全部」都要拿到范围里的每一行 ──
  const listFilters = {
    source: source === 'all' ? undefined : source,
    status: status === 'all' ? undefined : status,
    query: query.trim() || undefined,
    sort,
    before,
  };
  // 旧版本的机器不认 `before`、照旧全给:要动手的这一刻按同一个判据再筛一遍,❌ 把一个月内的也选进去。
  const keepForSelection = (entry: HistoryEntry) =>
    matchesSessionHistoryFilters(entry, { before }) && !bulk.hidden.has(entry.key) && !bulk.busyKeys.has(entry.key);
  const fetchSectionRows = async (section: HistorySection): Promise<SelectedSession[]> => {
    const pages = await Promise.all(
      section.members.map(({ machine, directory }) =>
        rpcOn(machineArg(machine))
          .sessionHistory.list({ ...listFilters, directory, limit: ALL_ROWS, mode: 'cached' })
          .then((page) => page.rows.map((row) => entryOf(machine, row)))
      )
    );
    return pages.flat().filter(keepForSelection).flatMap((entry) => {
      const picked = toSelected(entry, section.key);
      return picked ? [picked] : [];
    });
  };
  const fetchAllRows = async (): Promise<SelectedSession[]> => {
    const pages = await Promise.all(
      reachable.map((machine) =>
        rpcOn(machineArg(machine))
          .sessionHistory.listDirectories({ ...listFilters, limit: ALL_ROWS, sessionsPerDirectory: ALL_ROWS, mode: 'cached' })
          .then((page) =>
            page.rows.flatMap((row) => {
              const sectionKey = sectionOf(machine, row).key;
              return row.sessions.map((session) => ({ entry: entryOf(machine, session), sectionKey }));
            })
          )
      )
    );
    return pages.flat().flatMap(({ entry, sectionKey }) => {
      const picked = keepForSelection(entry) ? toSelected(entry, sectionKey) : null;
      return picked ? [picked] : [];
    });
  };
  const toggleSectionSelection = (section: HistorySection) => {
    const state = sectionCheck(selectedInSection(bulk.selection, section.key), sectionSelectable(section));
    if (state === 'on') {
      bulk.remove([...bulk.selection.rows.values()].filter((row) => row.sectionKey === section.key).map((row) => row.key));
      return;
    }
    setExpandedKey(null);
    bulk.addWhenRead(fetchSectionRows(section)).catch((error: unknown) => {
      log.error('select a whole section failed', { key: section.key, error: String(error) });
      setActionError(messageForUser(error));
    });
  };
  const selectAllFiltered = () => {
    bulk.addWhenRead(fetchAllRows(), true).catch((error: unknown) => {
      log.error('select all matching sessions failed', { error: String(error) });
      setActionError(messageForUser(error));
    });
  };
  // 「选中筛选出的全部 N 条」的 N:选了东西才数(每台一次,不带行);收起着等删的那几条不算。
  const selectableTotal = useSessionHistorySelectableTotal(listFilters, reachable, selecting);
  const filteredTotal = selectableTotal.known ? Math.max(0, selectableTotal.total - bulk.hidden.size) : null;

  const selectRow = (row: HistoryEntry, sectionKey: string, event?: React.MouseEvent<HTMLElement>) => {
    const picked = bulk.busyKeys.has(row.key) ? null : toSelected(row, sectionKey);
    // 在多选里、或按着 ⌘ / Ctrl / Shift 点:勾 / 取消这一行(第 2 稿「进多选」);勾不了的行在多选里点了不动。
    if (selecting || (event && (event.shiftKey || event.metaKey || event.ctrlKey))) {
      if (picked) {
        setActiveKey(row.key);
        setExpandedKey(null);
        bulk.toggle(picked, visibleSelectable, !!event?.shiftKey);
      }
      return;
    }
    setActiveKey(row.key);
    // 点一下展开详情,再点一下收起 —— 详情住在这条下面,❌ 常驻的右栏。
    setExpandedKey((currentKey) => (currentKey === row.key ? null : row.key));
  };

  const openSession = async (ref: Omit<SessionHistoryGuguRef, 'runtime'>, machine: string) => {
    // The one way a session is opened; another machine's with that machine and its project, so one the task list does not
    // draw opens too (the window mounts that machine's projects).
    const deviceId = machineArg(machine);
    onLeave();
    try {
      await openLink({ kind: 'session', sessionId: ref.sessionId, projectId: ref.projectId, ...(deviceId ? { deviceId } : {}) });
    } catch (e) {
      log.error('open session from session history failed', { ref, error: String(e) });
      toast({ title: messageForUser(e), variant: 'destructive' });
    }
  };

  const restore = async (ref: Omit<SessionHistoryGuguRef, 'runtime'>, machine: string) => {
    setActionError(null);
    try {
      const deviceId = machineArg(machine);
      if (deviceId) await remoteHostsStore.syncProjects(deviceId);
      // 会话 id 是这台机器从那台机器的应答里记下的,恢复的调用按它自己选线到那台机器。
      await restoreArchivedSession(ref);
      recordRestore(ref);
      // 列表不在这里补刷:恢复发出的 session:changed 由上面那条订阅接住。
      toast({ title: translate('sessionHistory.restoredToast') });
    } catch (e) {
      log.error('restore archived session failed', { ref, error: String(e) });
      setActionError(messageForUser(e));
    }
  };

  // 原件在哪台,预览 / 导入就问哪台。
  const importSourceOf = (machine: string): SessionImportSource =>
    resolveImportSource(machine, remoteHostsStore.device(machine)?.directTerminal === true);

  const importRows = async (picked: ReadonlyArray<{ machine: string; local: LocalSessionRow }>) => {
    if (picked.length === 0 || isImporting) return;
    setIsImporting(true);
    setActionError(null);
    setImportedCount(0);
    setOutcomes(null);
    const results: ImportOutcome[] = [];
    try {
      // 建在原件所在的那台机器上:原件在哪台,会话就归哪台。
      for (const [machine, rows] of Map.groupBy(picked, (row) => row.machine)) {
        const before = results.length;
        results.push(...await runImport(importSourceOf(machine), rows.map((row) => row.local),
          (done) => setImportedCount(before + done), (e) => describe(e, 'import', machine)));
      }
    } catch (e) {
      log.error('import local session failed', e);
      setActionError(translate('sessionImport.importFailed', { error: describe(e, 'import', picked[0]!.machine) }));
      setIsImporting(false);
      return;
    }
    setIsImporting(false);
    const counts = countOutcomes(results);
    // 只导一条、且成功了 → 直接把用户送进那条会话(弹窗已经关掉的不送);批量则留在弹窗里报账。
    const single = results.length === 1 ? results[0]! : null;
    if (single && single.kind !== 'failed') {
      if (single.kind === 'existing') {
        toast({
          title: translate('sessionImport.alreadyImportedTitle'),
          description: translate('sessionImport.alreadyImportedDescription'),
        });
      }
      if (mounted.current) await openSession({ projectId: single.projectId, sessionId: single.sessionId }, picked[0]!.machine);
      return;
    }
    if (single) {
      // 导入失败的原文(describeImportFailure 剥过壳 / 按机器说人话)。
      setActionError(translate('sessionImport.importFailed', { error: single.message }));
      return;
    }
    setOutcomes(results);
    if (counts.failed === 0) {
      toast({
        title: translate('sessionImport.importedToast', { count: counts.imported }),
        description: counts.existing > 0 ? translate('sessionImport.existingToast', { count: counts.existing }) : undefined,
      });
    }
    refreshAll();
  };

  const runAction = (row: HistoryEntry) => {
    if (row.gugu && row.status === 'active') {
      if (row.opens) void openSession(row.gugu, row.machine);
    } else if (row.gugu && row.status === 'archived') {
      const { projectId, sessionId } = row.gugu;
      void restore({ projectId, sessionId, agentUserId: row.gugu.agentUserId }, row.machine);
    } else if (row.local) void importRows([{ machine: row.machine, local: row.local }]);
  };

  // 键盘:上下移光标(跨节)、回车执行这一行的动作。焦点留在搜索框里也能用。
  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event)) return;
    // Esc 退出多选(第 2 稿「退出」:Esc、底部条最左的 ×、做完任一批量动作)。
    if (event.key === 'Escape' && selecting) {
      event.preventDefault();
      event.stopPropagation();
      bulk.clear();
      return;
    }
    if (rows.length === 0) return;
    const target = event.target as Node | null;
    const fromSearch = target === searchRef.current;
    const fromList = !!target && !!listRef.current?.contains(target);
    // ⌘A / Ctrl+A 勾这一屏展开着的(焦点在搜索框里时还是全选文字)。
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && fromList) {
      event.preventDefault();
      if (visibleSelectable.length > 0) bulk.add(visibleSelectable);
      return;
    }
    if (!fromSearch && !fromList) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const base = activeIndex < 0 ? 0 : activeIndex;
      setActiveKey(rows[(base + delta + rows.length) % rows.length].key);
    } else if (event.key === 'Enter' && active) {
      event.preventDefault();
      runAction(active);
    }
  };

  const filtered = Boolean(query.trim() || source !== TAB_FILTERS[tab].source || status !== TAB_FILTERS[tab].status
    || machineFilter !== null || before !== undefined);
  // 节头的名字 = 项目名;对不上项目的目录 = 目录末级名,完整路径悬停看。
  // 同一页里两节末级名撞了(一堆 …/task-home)才退回末两级,❌ 让两节长得一模一样。
  const labelCounts = countSectionLabels(sections);
  const sectionLabel = (section: HistorySection) =>
    section.path && (labelCounts.get(section.label) ?? 0) > 1 ? shortenPath(section.path, '') : section.label;
  // 筛选菜单的触发钮上写着当前生效的那一档。
  const filterSummary = tab === 'restore'
    ? translate(status === 'all' ? 'sessionHistory.statusAll' : STATUS_MESSAGE_KEY[status])
    : source === 'all' ? translate('sessionHistory.sourceAll') : sourceLabel(source, translate);
  // 索引进度:还在补的那几台加起来。
  const { indexing, progress } = indexingProgress(states);
  const verifying = source === 'codex' || source === 'all'
    ? states.reduce((sum, state) => sum + (state?.page?.local?.codexPending ?? 0), 0) : 0;
  const localPage = byMachine[LOCAL_IMPORT_DEVICE]?.page;
  sectionsRef.current = sections;
  viewRef.current = {
    topUp: topUpAfterHide,
    sectionLabel: (key) => {
      const section = sections.find((candidate) => candidate.key === key);
      return section ? sectionLabel(section) : key;
    },
    // 节里能勾的活跃会话(离线机器的摘要行勾不了):归档框标题「归档 gugu 项目里的 N 条」只在选中的就是整节时用。
    sectionActive: (key) => {
      const section = sections.find((candidate) => candidate.key === key);
      return section ? Math.max(0, section.statusCounts.active - section.offline.length) : 0;
    },
    refresh: refreshAll,
  };
  // 同一时间只跑一个批量删除(第 2 稿「删除中再操作」):在删的时候行上不长垃圾桶。只订种类:进度每批变,面板不跟着重画。
  const jobKind = useHistoryJobKind(bulk.jobs);
  const running = bulk.busyKeys.size > 0;
  useLayoutEffect(() => {
    onBusyChange?.(running);
  }, [running, onBusyChange]);
  const deleteAllowed = jobKind !== 'delete';
  // 行上的动作:每行给同一个函数(行带着自己回来),行组件 memo 才挡得住整页重画。
  const onRowSelect = useStableHandler((row: HistoryEntry, sectionKey: string, event: React.MouseEvent<HTMLElement>) =>
    selectRow(row, sectionKey, event)
  );
  const onRowAction = useStableHandler((row: HistoryEntry) => runAction(row));
  const describeRowPreviewError = useStableHandler((error: unknown, row: HistoryEntry) => describe(error, 'preview', row.machine));
  const onRowToggle = useStableHandler((row: HistoryEntry, sectionKey: string, event: React.MouseEvent<HTMLElement>) => {
    const one = bulk.busyKeys.has(row.key) ? null : toSelected(row, sectionKey);
    if (!one) return;
    setActiveKey(row.key);
    setExpandedKey(null);
    bulk.toggle(one, visibleSelectable, event.shiftKey);
  });
  const onRowDelete = useStableHandler((row: HistoryEntry, sectionKey: string) => {
    const one = toSelected(row, sectionKey);
    if (one) bulk.deleteOne(one);
  });

  const renderItem = (item: ListItem) => {
    const { section } = item;
    if (item.kind === 'head') return renderHead(section);
    if (item.kind === 'loading') {
      return (
        <div className="flex h-15 items-center justify-center pb-4" data-testid="session-history-section-loading">
          <LoadingIndicator size="inline" />
        </div>
      );
    }
    if (item.kind === 'more') {
      return (
        <div className="pt-2 pb-4">
          <Button
            variant="ghost"
            size="xs"
            className="ml-2 text-foreground-muted"
            data-testid="session-history-section-load-more"
            disabled={loadingSections.has(section.key)}
            onClick={() => loadMoreRows(section)}
          >
            {translate('sessionHistory.loadMoreRows', { count: Math.min(SECTION_PAGE, item.notShown), remaining: item.notShown })}
          </Button>
        </div>
      );
    }
    const { row } = item;
    const rowBusy = bulk.busyKeys.has(row.key);
    const isExpanded = expandedKey === row.key;
    return (
      // 一节的行拼成一块密度面板(docs/design/ui-visual-spec.md §6.6):首尾两行带圆角。
      <div
        className={cn('bg-foreground/[0.02] dark:bg-foreground/[0.03]', item.first && 'rounded-t-sm', item.last && 'rounded-b-sm')}
        data-section-key={section.key}
      >
        <SessionHistoryRow
          row={row}
          sectionKey={section.key}
          isSelected={row.key === active?.key}
          isHighlighted={row.key === highlightedKey}
          isExpanded={isExpanded}
          onSelect={onRowSelect}
          onAction={onRowAction}
          // 预览问哪台在这里读(那台的连法变了,展开着的这一行跟着变);没展开的行不要。
          previewSource={isExpanded ? importSourceOf(row.machine) : null}
          describePreviewError={describeRowPreviewError}
          machineLabel={spansMachines ? labelOf(row.machine) : null}
          machineStatus={row.offline ? isOffline(row.machine) ? translate('machinePicker.offline')
            : machineUnavailableReason(remoteHostsStore.connectionState(row.machine), labelOf(row.machine), translate)
            : undefined}
          actionDisabled={(row.offline && !row.opens) || (isImporting && row.status === 'not-imported')}
          selectable={selectableEntry(row)}
          picked={bulk.selection.rows.has(row.key)}
          busy={rowBusy}
          selecting={selecting}
          onToggle={onRowToggle}
          onDelete={deleteAllowed && !rowBusy ? onRowDelete : undefined}
        />
      </div>
    );
  };

  const renderHead = (section: HistorySection) => {
    const open = isSectionOpen(section);
    const picked = selectedInSection(bulk.selection, section.key);
    const selectableCount = sectionSelectable(section);
    const hidden = hiddenBySection.get(section.key);
    // 节头只占一行:项目名、「活跃 8 条，已归档 128 条」,选了这一节的再写「已选 12」(第 2 稿)。
    const counts = (
      [
        ['sessionHistory.countActive', section.statusCounts.active - (hidden?.active ?? 0)],
        ['sessionHistory.countArchived', section.statusCounts.archived - (hidden?.archived ?? 0)],
        ['sessionHistory.countNotImported', section.statusCounts['not-imported']],
      ] as Array<[SessionMessageLookupKey, number]>
    )
      .filter(([, count]) => count > 0)
      .map(([key, count]) => translate(key, { count }))
      .join(translate('sessionHistory.countSeparator'));
    return (
      <div className="pb-2" data-testid="session-history-section" data-section-key={section.key} data-open={open || undefined}>
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={translate('sessionHistory.sectionToggle', { section: sectionLabel(section) })}
          data-testid="session-history-section-head"
          onClick={() => toggleSection(section)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            toggleSection(section);
          }}
          className="group/head flex h-10 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm select-none hover:bg-row-hover"
        >
          {/* 勾选框与行的那一格对齐:收起时也能勾,连没展开的一起选;选了一部分显示横杠,再点一下 = 整节全选。 */}
          <span className="flex w-4 shrink-0 items-center">
            {selectableCount > 0 ? (
              <HistoryCheckbox
                state={sectionCheck(picked, selectableCount)}
                label={translate('sessionHistory.sectionCheckTip', { count: selectableCount })}
                onClick={() => toggleSectionSelection(section)}
                testId="session-history-section-check"
                className={cn(
                  'transition-opacity duration-100',
                  selecting || picked > 0 ? 'opacity-100' : 'opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100'
                )}
              />
            ) : null}
          </span>
          <ChevronDown className={cn('size-4 shrink-0 text-foreground-muted transition-transform duration-100', !open && '-rotate-90')} />
          <Folder className="size-4 shrink-0 text-foreground-muted" />
          <span className="truncate font-medium text-foreground" title={section.path ?? undefined} data-testid="session-history-section-name">
            {sectionLabel(section)}
          </span>
          {section.machine && spansMachines ? (
            <span className="shrink-0 text-foreground-muted" data-testid="session-history-section-machine">
              {labelOf(section.machine)}
            </span>
          ) : null}
          {/* 我们的特色之一:这一节里出现过的 agent,一排图标(最多 3 个)。 */}
          {section.providers.length > 0 ? (
            <span className="flex shrink-0 items-center gap-1" data-testid="session-history-section-agents">
              {section.providers.slice(0, SECTION_AGENT_ICONS).map((providerId) => (
                <AgentIcon key={providerId} id={providerId} size={14} />
              ))}
            </span>
          ) : null}
          <span className="mr-auto ml-3 truncate text-foreground-muted tabular-nums" data-testid="session-history-section-count">
            {counts}
          </span>
          {picked > 0 ? (
            <span
              className="flex h-5 shrink-0 items-center rounded-md bg-row-selected px-2 text-xs text-foreground tabular-nums"
              data-testid="session-history-section-picked"
            >
              {translate('sessionHistory.sectionPicked', { count: picked })}
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div ref={rootRef} onKeyDown={handleKeyDown} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-5 pt-3 pb-2">
        <div className="flex min-h-8 items-center justify-between gap-4">
          <SegmentedTabs<RestoreImportTab>
            ariaLabel={translate('sessionImport.restoreOrImport')}
            value={tab}
            onChange={changeTab}
            items={[
              { value: 'restore', label: translate('sessionHistory.restore'), testId: 'restore-import-tab-restore' },
              { value: 'import', label: translate('sessionHistory.import'), testId: 'restore-import-tab-import' },
            ]}
          />
          {isImporting && (
            <span className="flex items-center gap-2 text-xs text-foreground-muted" role="status" data-testid="session-history-importing">
              <LoadingIndicator size="inline" />
              {translate('sessionHistory.importingCount', { count: importedCount })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            ref={searchRef}
            autoFocus
            data-autofocus
            value={rawQuery}
            onChange={(event) => setRawQuery(event.target.value)}
            placeholder={translate('sessionHistory.searchPlaceholder')}
            aria-label={translate('sessionHistory.searchLabel')}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="session-history-list"
            aria-activedescendant={active ? historyOptionId(active.key) : undefined}
            containerClassName="min-w-48 flex-1"
            data-testid="session-history-search"
          />
          <HistoryTimeFilterButton value={timeFilter} onChange={changeTime} />
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="outline" className="max-w-40 justify-start font-normal text-foreground" data-testid="session-history-filter" />}
            >
              <ListFilter className="size-4 text-foreground-muted" />
              <span className="min-w-0 flex-1 truncate text-left">{filterSummary}</span>
              <ChevronDown className="size-4 text-foreground-muted" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="whitespace-nowrap">
              {tab === 'restore' ? (
                <DropdownMenuGroup label={translate('sessionHistory.colStatus')}>
                  <DropdownMenuRadioGroup value={status} onValueChange={(value: StatusFilter) => setStatus(value)}>
                    {RESTORE_STATUSES.map((value) => (
                      <DropdownMenuRadioItem key={value} value={value} data-testid={`session-history-filter-status-${value}`}>
                        {translate(value === 'all' ? 'sessionHistory.statusAll' : STATUS_MESSAGE_KEY[value])}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
              ) : (
                <DropdownMenuGroup label={translate('sessionHistory.colSource')}>
                  <DropdownMenuRadioGroup value={source} onValueChange={(value: SourceFilter) => setSource(value)}>
                    {IMPORT_SOURCES.map((value) => (
                      <DropdownMenuRadioItem key={value} value={value} data-testid={`session-history-filter-source-${value}`}>
                        {value === 'all' ? translate('sessionHistory.sourceAll') : sourceLabel(value, translate)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuGroup label={translate('sessionHistory.sortLabel')}>
                <DropdownMenuRadioGroup value={sort} onValueChange={(value: SessionHistorySort) => setSort(value)}>
                  {SORT_OPTIONS.map((value) => (
                    <DropdownMenuRadioItem key={value} value={value} data-testid={`session-history-filter-sort-${value}`}>
                      {translate(SORT_KEY[value])}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
            <DropdownMenu onOpenChange={(open) => { if (!open) machineSearch.search?.onChange(''); }}>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="outline"
                    className="max-w-40 justify-start font-normal text-foreground"
                    aria-label={translate('sessionHistory.machineFilter')}
                    data-testid="session-history-machine"
                  />
                }
              >
                <Monitor className="size-4 text-foreground-muted" />
                <span className="min-w-0 flex-1 truncate text-left">
                  {filterChoice?.label ?? translate('sessionHistory.machineAll')}
                </span>
                <ChevronDown className="size-4 text-foreground-muted" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={`whitespace-nowrap ${searchableMenuClassName}`}>
                {machineSearch.search ? <MenuSearch {...machineSearch.search} /> : null}
                <DropdownMenuRadioGroup
                  value={machineFilter ?? ''}
                  onValueChange={(value: string) => setPickedMachine(value ? value : null)}
                >
                  <DropdownMenuRadioItem value="" data-testid="session-history-machine-all">
                    {translate('sessionHistory.machineAll')}
                  </DropdownMenuRadioItem>
                  {machineSearch.shown.map((choice) => (
                    <DropdownMenuRadioItem key={choice.id} value={choice.id} data-testid={`session-history-machine-${choice.id}`}
                      className={cn(isOffline(choice.id) && 'text-foreground-muted')}>
                      {isOffline(choice.id) && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground-passive" />}
                      <MenuRowName state={isOffline(choice.id) && <small className="text-foreground-muted">{translate('machinePicker.offline')}</small>}>
                        {choice.label}
                      </MenuRowName>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={setScroller} data-growing-list="" className={cn('relative min-h-0 flex-1 overflow-y-auto px-5', selecting ? 'pb-20' : 'pb-4')} data-testid="restore-import-scroll">
          {tab === 'import' && outcomes ? (
            <div className="mt-6 flex flex-col gap-2">
              <ImportSummary outcomes={outcomes} />
              <Button variant="ghost" size="sm" className="self-start" onClick={() => setOutcomes(null)}>
                {translate('common.close')}
              </Button>
            </div>
          ) : null}

          <MachineConnectionNotice hidden={allUnavailable} issues={machineIssues} content="sessions" className="mt-6" onRetry={retryHistoryIssues} />
          {verifying > 0 && (
            <div className="mt-6 flex items-center gap-2 text-sm text-foreground-muted" role="status" data-testid="session-history-verifying">
              <LoadingIndicator size="inline" />
              {translate('sessionImport.verifyingCodex', { count: verifying })}
            </div>
          )}
          {states.some(state => state?.page?.local?.codexUnavailable) && (
            <ReadFailed kind="block" className="mt-6" message={translate('sessionImport.error.codexIndexUnreadable')} onRetry={refreshAll} />
          )}
          {localFailed && !allUnavailable && (
            <ReadFailed kind="block" className="mt-6" message={describe(byMachine[LOCAL_IMPORT_DEVICE]?.cause, 'list', LOCAL_IMPORT_DEVICE)} onRetry={refreshAll} />
          )}

          <div
            ref={listRef}
            id="session-history-list"
            role="listbox"
            aria-label={translate('sessionImport.restoreOrImport')}
            aria-busy={isLoading || isIndexing || verifying > 0}
            data-testid="session-history-list"
            className="mt-1"
          >
            {allUnavailable ? <MachineConnectionEmpty reason={translate('sessionImport.remoteUnreachable', { device: machineIssues.map(issue => issue.name).slice(0, 2).join(locale.startsWith('zh') ? '、' : ', ') })}
              onRetry={() => retryHistoryIssues(machineIssues.map(issue => issue.id))} /> : holdFirstDraw || (sections.length === 0 && isLoading) ? (
              <div className="flex items-center justify-center gap-2 p-8 text-sm text-foreground-muted">
                <LoadingIndicator size="inline" />
                {translate('sessionImport.loading')}
              </div>
            ) : !verifying && shownSections.length === 0 && failed.length === 0 && !machineIssues.some(issue => issue.offline) ? (
              <div className={filtered ? 'p-8 text-center' : 'px-8 pb-8 pt-16 text-center'} data-testid="session-history-empty">
                {status === 'archived' && !query.trim() ? (
                  // 第 2 稿「已归档清空」:说清这里放的是什么、能做什么。
                  <div className="py-10" data-testid="session-history-empty-archived">
                    <p className="text-sm text-foreground">{translate('sessionHistory.emptyArchived')}</p>
                    <p className="mt-1 text-xs text-foreground-muted">{translate('sessionHistory.emptyArchivedHint')}</p>
                  </div>
                ) : filtered ? (
                  <p className="text-sm text-foreground-muted">{translate('sessionImport.emptyNoMatch')}</p>
                ) : tab === 'import' ? (
                  <p className="text-sm text-foreground-muted">{translate('sessionImport.none')}</p>
                ) : (
                  <PaneEmptyState art={<Illustration name="no-tasks" />}
                    caption={translate('sessionHistory.emptyNone')} hint={translate('sessionHistory.emptyNoneHint')} />
                )}
                {isIndexing && (
                  <p className="mt-1 text-xs leading-relaxed text-foreground-tertiary-muted">
                    {translate('sessionImport.emptyHintIndexing')}
                  </p>
                )}
              </div>
            ) : (
              <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((virtual) => (
                  <div
                    key={virtual.key}
                    ref={virtualizer.measureElement}
                    data-index={virtual.index}
                    inert={isStale(items[virtual.index]!)}
                    className="absolute top-0 left-0 w-full"
                    style={{ transform: `translateY(${virtual.start - listTop}px)` }}
                  >
                    {renderItem(items[virtual.index]!)}
                  </div>
                ))}
              </div>
            )}
            {/* 等过了首帧那一会儿还没读到的机器:它的行到了并进上面的节、新节接在最后,这里先说一句在读哪台。 */}
            {!holdFirstDraw && sections.length > 0
              ? readingMachines.map((machine) => (
                  <p key={machine} className="flex items-center gap-2 px-2 text-xs text-foreground-muted" data-testid="session-history-machine-reading">
                    <LoadingIndicator size="inline" />
                    {translate('sessionHistory.machineReading', { device: labelOf(machine) })}
                  </p>
                ))
              : null}
          </div>

          {/* 脚部:滚动加载的哨兵 + 索引进度。模板上没有总计行 —— 总计只给读屏。 */}
          <div ref={moreRef} className="mt-6 flex min-h-4 flex-wrap items-center gap-3 text-xs text-foreground-muted">
            {hasMore ? <LoadingIndicator size="inline" /> : null}
            {!verifying && (
              <span data-testid="session-history-total" className="sr-only">
                {translate('sessionHistory.totalDirectories', { count: sections.length })}
              </span>
            )}
            {!verifying && indexing.length > 0 ? (
              <span className="flex items-center gap-2" data-testid="session-history-progress" role="status" aria-live="polite">
                <LoadingIndicator size="inline" />
                {progress
                  ? translate('sessionImport.indexing', {
                      indexed: progress.reduce((sum, local) => sum + local.indexed, 0),
                      discovered: progress.reduce((sum, local) => sum + local.discovered, 0),
                    })
                  : translate('sessionImport.emptyHintIndexing')}
              </span>
            ) : null}
            {tab === 'import' && localPage && localPage.local === null ? <span>{translate('sessionHistory.localUnavailable')}</span> : null}
          </div>

          {actionError ? (
            <p className="text-sm leading-relaxed text-foreground-destructive">{actionError}</p>
          ) : null}
        </div>

        {/* 底部操作条:选了东西才出现,浮在列表底部;批量在跑(超过一批)时变成进度 + 停止。 */}
        <SessionHistoryBulkBar
          selection={bulk.selection}
          total={filteredTotal}
          timeLabel={timeLabel}
          jobs={bulk.jobs}
          onClear={bulk.clear}
          onSelectAll={selectAllFiltered}
          onKeepOnly={bulk.keepOnly}
          onAction={bulk.runAction}
          onStop={bulk.stopJob}
        />
      </div>
    </div>
  );
});
