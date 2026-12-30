import { isAbsolute } from 'node:path';
import { canonicalPathAsync, placeUnder } from '@gugu/session-core/files';
import { eq, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { appShutdownSignal } from '@main/app/app-shutdown';
import { db } from '@main/db/client';
import { sessions, projects, workspaces } from '@main/db/schema';
import { agentIdsBySession } from '@main/core/sessionpage/sessionpage-session-agent';
import { codexImportIdentities } from '@main/core/session-import/codex-import-identity';
import { log } from '@main/lib/logger';
import { hasLocalSessionSource, getLocalSessionSource } from '@main/core/session-import/host-source';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { isImplicitSessionHomeProjectId } from '@shared/core/projects/session-home-project';
import {
  LOCAL_SESSION_ENGINE_PROVIDER,
  type ListLocalSessionsResult,
  type LocalSessionRow,
} from '@shared/core/session-import/session-import';
import {
  SESSION_HISTORY_SOURCES,
  SESSION_HISTORY_STATUSES,
  SESSION_HOME_SECTION_KEY,
  compareSessionHistoryRows,
  compareSessionHistorySections,
  displaySessionTitle,
  matchesSessionHistoryFilters,
  type SessionHistoryDirectoryPage,
  type SessionHistoryDirectoryParams,
  type SessionHistoryDirectoryRow,
  type SessionHistoryPage,
  type SessionHistoryParams,
  type SessionHistoryRow,
} from '@shared/core/session-history/session-history';
import { sessionName } from '@main/core/sessions/session-name';
import { localGroupsOf } from './local-session-group';
import { sqliteTextToMs as toEpochMs } from '@main/core/usage/local-day';

// spec session-page「会话历史」(#6083):把咕咕自己的会话(活跃 + 已归档)与本机引擎磁盘上还没导入的会话
// 合成**一张表**,筛 / 排全在这里做完再切页;目录视图(默认)= 同一份筛选结果按节聚合 —— 按目录(独立任务
// 另成一节)—— 每节随行带回头几条会话。筛与排的函数在 @shared,渲染层归并几台机器时用同一份。
//
// 为什么不在渲染层排:本机索引是分轮的(cached 首帧 → fresh 多轮,见 use-session-history),只对
// 「当前已索引的那 200 条」排序,索引没走完时给出的「最早 / 最晚」是错的。这里向索引要**全量已索引行**
// (不切页),与库表合并后再排、再切 —— 索引仍可能没走完,但那由 `local.pending` 原样透出,渲染层照旧
// 显示进度,而不是拿半截索引冒充全集。
//
// 账号边界:这里读的是与侧栏同一张 `conversations` 表(同一个库、同一份可见域),只是**不再**滤掉
// `archived_at`;本机引擎原件同机人人可读(product spec 明写的边界)。
// ❌ 没有借「统一」多露出任何别的账号的咕咕会话。

const DEFAULT_LIMIT = 200;

/** SQLite text time or ISO string → ms; one that does not parse is "none", never NaN in a sort. */
export { toEpochMs };

type GuguJoinedRow = {
  session: typeof sessions.$inferSelect;
  projectName: string;
  projectPath: string;
  projectKind: 'project' | 'workspace';
  workspacePath: string | null;
  parentConfig: typeof sessions.$inferSelect.config;
};

/** The rows the list can show under this status; the other rows are not joined, and their config is not decoded. */
async function readGuguRows(status: SessionHistoryParams['status']): Promise<GuguJoinedRow[]> {
  if (status === 'not-imported') return [];
  const parent = alias(sessions, 'parent_session');
  return db
    .select({
      session: sessions,
      projectName: projects.name,
      projectPath: projects.path,
      projectKind: projects.kind,
      workspacePath: workspaces.path,
      parentConfig: parent.config,
    })
    .from(sessions)
    .innerJoin(projects, eq(projects.id, sessions.projectId))
    .leftJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
    .leftJoin(parent, eq(parent.id, sessions.parentSessionId))
    .where(status === undefined ? undefined : status === 'archived' ? isNotNull(sessions.archivedAt) : isNull(sessions.archivedAt));
}

/** What counting and matching need of every session, whatever the list shows. */
function readSessionIndex() {
  return db
    .select({
      id: sessions.id,
      parentSessionId: sessions.parentSessionId,
      provider: sessions.provider,
      providerSessionId: sessions.providerSessionId,
      archivedAt: sessions.archivedAt,
    })
    .from(sessions);
}

/**
 * 「子会话」= 挂在它下面的,按父会话这条边递归(与归档的 `familyOf` 同一条规则,fork 不在其中)。别的机器上的父会话
 * 不在这张表里,所以只看本机那一格。一遍从叶子往上加;剩下没加完的在环上,环上每一条够得到整个环和挂在环上的全部。
 */
function countDescendants(rows: ReadonlyArray<{ id: string; parentSessionId: string | null }>): Map<string, number> {
  const counts = new Map(rows.map((row) => [row.id, 0]));
  const parentOf = new Map(rows.flatMap((row) =>
    row.parentSessionId && row.parentSessionId !== row.id && counts.has(row.parentSessionId) ? [[row.id, row.parentSessionId] as const] : []));
  /** Children not added to their parent yet. */
  const waiting = new Map<string, number>();
  for (const parent of parentOf.values()) waiting.set(parent, (waiting.get(parent) ?? 0) + 1);
  const ready = rows.filter((row) => !waiting.has(row.id)).map((row) => row.id);
  // The loop also walks what it appends.
  for (const id of ready) {
    const parent = parentOf.get(id);
    if (!parent) continue;
    counts.set(parent, counts.get(parent)! + counts.get(id)! + 1);
    const left = waiting.get(parent)! - 1;
    if (left > 0) waiting.set(parent, left);
    else {
      waiting.delete(parent);
      ready.push(parent);
    }
  }
  for (const start of waiting.keys()) {
    const loop = [start];
    for (let id = parentOf.get(start)!; id !== start; id = parentOf.get(id)!) loop.push(id);
    const size = loop.reduce((sum, id) => sum + counts.get(id)! + 1, 0);
    for (const id of loop) {
      counts.set(id, size - 1);
      waiting.delete(id);
    }
  }
  return counts;
}

function toGuguRow(
  joined: GuguJoinedRow,
  descendants: Map<string, number>,
  agentUserId = joined.session.config?.agentUserId
): SessionHistoryRow {
  const { session } = joined;
  const standalone = isImplicitSessionHomeProjectId(session.projectId);
  const archivedAt = toEpochMs(session.archivedAt);
  const parentId = session.parentSessionId;
  return {
    key: `gugu:${session.id}`,
    source: 'gugu',
    status: archivedAt === null ? 'active' : 'archived',
    title: displaySessionTitle(sessionName(session)),
    providerSessionId: session.providerSessionId ?? null,
    providerId: session.provider ?? null,
    // 独立任务住在用户从没见过的 task-home 项目里(spec session-page 任务分区),它的路径不是用户的目录。
    directory: standalone ? null : (joined.workspacePath ?? joined.projectPath),
    projectName: standalone ? null : joined.projectName,
    updatedAt: toEpochMs(session.updatedAt) ?? 0,
    lastPromptAt: toEpochMs(session.lastInteractedAt),
    addedAt: toEpochMs(session.createdAt),
    archivedAt,
    childCount: descendants.get(session.id) ?? 0,
    parentTitle: parentId ? sessionName({ id: parentId, config: joined.parentConfig }) : null,
    gugu: {
      ...(agentUserId && { agentUserId }),
      projectId: session.projectId,
      sessionId: session.id,
      runtime: (session.runtime as SessionRuntime | null) ?? 'pty',
    },
  };
}

function toLocalRow(local: LocalSessionRow): SessionHistoryRow {
  return {
    key: `local:${local.filePath}`,
    source: local.engine,
    status: 'not-imported',
    title: displaySessionTitle(local.title),
    providerSessionId: local.providerSessionId,
    providerId: LOCAL_SESSION_ENGINE_PROVIDER[local.engine] ?? null,
    directory: local.cwd,
    projectName: null,
    updatedAt: local.updatedAt,
    lastPromptAt: local.updatedAt,
    addedAt: null,
    archivedAt: null,
    childCount: 0,
    parentTitle: null,
    local,
  };
}

function emptyCounts<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

function maxOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** 各来源 / 各状态的计数不受筛选影响:咕咕会话从全表的那份索引数,❌ 从按状态读回来的行数。 */
function countSessions(sessionIndex: ReadonlyArray<{ archivedAt: string | null }>, localRows: readonly SessionHistoryRow[]) {
  const countsBySource = emptyCounts(SESSION_HISTORY_SOURCES);
  const countsByStatus = emptyCounts(SESSION_HISTORY_STATUSES);
  countsBySource.gugu = sessionIndex.length;
  for (const session of sessionIndex) countsByStatus[toEpochMs(session.archivedAt) === null ? 'active' : 'archived'] += 1;
  for (const row of localRows) {
    countsBySource[row.source] += 1;
    countsByStatus[row.status] += 1;
  }
  return { countsBySource, countsByStatus };
}

type Collected = {
  /** 命中筛选的会话,尚未排序。 */
  matching: SessionHistoryRow[];
  countsBySource: Record<SessionHistoryRow['source'], number>;
  countsByStatus: Record<SessionHistoryRow['status'], number>;
  directories: SessionHistoryPage['directories'];
  local: SessionHistoryPage['local'];
  /** 这一行归哪一节:项目目录;不在任何项目下的 → 它的仓库 / 目录;没有目录为 null。 */
  groupOf: (row: SessionHistoryRow) => { key: string | null; projectName: string | null };
};

/** The section keys that are `folder` or a folder inside it. The disk is asked once a section, ❌ once a session. */
async function keysUnder(folder: string, keys: ReadonlySet<string | null>): Promise<Set<string | null>> {
  const root = await canonicalPathAsync(folder);
  const inside = await Promise.all(
    [...keys].map(async (key) => key !== null && isAbsolute(key) && placeUnder(root, await canonicalPathAsync(key)) !== null)
  );
  return new Set([...keys].filter((_, index) => inside[index]));
}

/** 两种视图共用的前半段:读库 + 读索引 → 合并去重 → 计数 → 筛选。排序 / 聚合 / 切页由调用方做。 */
async function collect(params: SessionHistoryParams): Promise<Collected> {
  const [guguJoined, sessionIndex, localProjects, localPage] = await Promise.all([
    readGuguRows(params.status),
    readSessionIndex(),
    db.select({ projectId: projects.id, projectPath: projects.path, projectName: projects.name }).from(projects),
    params.status !== 'archived' && hasLocalSessionSource()
      ? getLocalSessionSource().list({
          // 全量:排序要在合并之后做,切页之前的任何截断都会把「最早」截没。
          limit: Number.MAX_SAFE_INTEGER,
          mode: params.mode,
          hydrateBudgetMs: params.hydrateBudgetMs,
        })
      : Promise.resolve<ListLocalSessionsResult | null>(null),
  ]);

  const descendants = countDescendants(sessionIndex);
  // 已归档的行带上它的智能体身份:恢复后侧栏按它把私聊排上来。
  const bindings = params.status !== 'active' && params.status !== 'not-imported' && guguJoined.some(({ session }) => session.archivedAt)
    ? await agentIdsBySession(process.env) : null;
  const guguRows = guguJoined.map((joined) => toGuguRow(joined, descendants,
    bindings?.get(joined.session.id)?.replace(/^user:/, '')));

  // Codex resumes in its managed home. A binding alone must not hide the original needed to repair it.
  const imported = new Set<string>();
  for (const session of sessionIndex) {
    imported.add(session.id);
    if (session.provider !== 'codex' && session.providerSessionId) imported.add(session.providerSessionId);
  }
  const originals = localPage?.rows ?? [];
  const codex = originals.filter(row => row.engine === 'codex');
  let codexUnavailable = false;
  const importedCodex = await codexImportIdentities(codex, appShutdownSignal).catch((error: unknown) => {
    log.warn('[session-history] Could not check Codex imports', { error });
    codexUnavailable = true;
    return null;
  });
  let codexPending = 0;
  const localRows = originals.filter(row => {
    if (row.engine !== 'codex') return !imported.has(row.providerSessionId);
    if (!importedCodex) return false;
    const state = importedCodex.get(row)?.verification;
    if (state === 'pending') { codexPending++; return false; }
    return state !== 'verified';
  }).map(toLocalRow);

  const all = [...guguRows, ...localRows];

  // 本机行没有咕咕项目,按「它所在的 git 仓库」归节(同一仓库的子目录、worktree 并成一节);不在仓库里的按目录本身。
  // 本机的项目(有没有任务都算)只收**它自己那个仓库之内**的原件:项目路径是 cwd 或 cwd 的上级,且不高出 cwd 所在仓库的根
  // (不在仓库里时 = 就是 cwd 本身)。❌ 纯前缀匹配 —— 一个路径是 /Users 的项目会把它底下几千条原件全吞掉
  // (mac1 2026-09-24 读数:一节 3424 条)。
  // Only rows the directory picker can count are grouped: a source or status that rules local rows out reads no folder.
  const pickable = (row: SessionHistoryRow) => (!params.source || row.source === params.source) && (!params.status || row.status === params.status);
  const localGroupOf = await localGroupsOf(localProjects, localRows.filter(pickable).map((row) => row.directory));
  const sessionHomeGroup = { key: SESSION_HOME_SECTION_KEY, projectName: null };
  // 咕咕行直接认它自己的项目目录(工作区 worktree 常常不在项目路径之下,按前缀猜会猜丢);独立任务与任务工作区
  // (#609 workspace:咕咕为自己的需要记的目录,不是项目)进任务那一节。本机行按仓库 / 目录归。一个目录一节。
  const guguGroupOf = new Map(
    guguJoined.map((j) => [
      `gugu:${j.session.id}`,
      isImplicitSessionHomeProjectId(j.session.projectId) || j.projectKind === 'workspace'
        ? sessionHomeGroup
        : { key: j.projectPath, projectName: j.projectName },
    ])
  );
  const groupOf = (row: SessionHistoryRow): { key: string | null; projectName: string | null } => {
    const gugu = guguGroupOf.get(row.key);
    if (gugu) return gugu;
    const local = localGroupOf(row.directory);
    return { key: local.key, projectName: local.label };
  };

  const { countsBySource, countsByStatus } = countSessions(sessionIndex, localRows);
  const directoryCounts = new Map<string | null, { projectName: string | null; count: number }>();
  for (const row of all) {
    // 项目下拉的候选跟着「类型 / 状态」走:默认只看咕咕会话时,❌ 把本机几千条原件的 /tmp 目录列进下拉。
    if (!pickable(row)) continue;
    const group = groupOf(row);
    const entry = directoryCounts.get(group.key) ?? { projectName: group.projectName, count: 0 };
    entry.count += 1;
    directoryCounts.set(group.key, entry);
  }
  const directories = [...directoryCounts]
    .map(([directory, { projectName, count }]) => ({ directory, projectName, count }))
    // 全部列出(项目下拉可搜索,❌ 只给条数最多的前 N 个 —— 剩下的就再也选不到)。
    .sort((a, b) => b.count - a.count || (a.directory ?? '').localeCompare(b.directory ?? ''));

  const sectionsWithin = params.within === undefined ? null : await keysUnder(params.within, new Set(all.map((row) => groupOf(row).key)));
  const matching = all.filter(
    (row) =>
      matchesSessionHistoryFilters(row, params) &&
      (params.directory === undefined ? true : groupOf(row).key === params.directory) &&
      (sectionsWithin === null || sectionsWithin.has(groupOf(row).key))
  );

  return {
    matching,
    countsBySource,
    countsByStatus,
    directories,
    local: localPage
      ? {
          discovered: localPage.discovered,
          indexed: localPage.indexed,
          pending: (localPage.pending ?? 0) + codexPending,
          ...(codexPending && { codexPending }),
          stale: localPage.stale,
          ...(codexUnavailable ? { codexUnavailable: true } : {}),
        }
      : null,
    groupOf,
  };
}

/** 平铺视图(也是「只看某目录」那一节的读法):筛选 → 排序 → 切页,一会话一行。 */
export async function listSessionHistory(params: SessionHistoryParams = {}): Promise<SessionHistoryPage> {
  const sort = params.sort ?? 'updated';
  const limit = params.limit ?? DEFAULT_LIMIT;
  const offset = params.offset ?? 0;
  const { matching, countsBySource, countsByStatus, directories, local } = await collect(params);
  const compare = compareSessionHistoryRows(sort);
  const sorted = matching.sort(params.status === 'archived' && !params.sort
    ? (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || compare(a, b)
    : compare);
  return {
    // 切页在排序**之后**:第 n 页就是全集里排好序的那一截,❌ 先切再排。
    rows: sorted.slice(offset, offset + limit),
    matched: sorted.length,
    countsBySource,
    countsByStatus,
    directories,
    local,
  };
}

/**
 * 目录视图(默认):筛选 → 按节聚合 → 排序 → 切页,一节一行(节 = `collect` 的 groupOf),每节随行带回头 `sessionsPerDirectory` 条。
 * 聚合在筛选**之后**:节头的计数就是「这个目录里符合当前筛选的有几条」,节内看到的与数字一致。
 * 没有目录的会话(独立任务 / 读不出 cwd 的原件)拢成 key 为 '' 的一节,展开时用 `directory: null` 取。
 */
export async function listSessionHistoryDirectories(
  params: SessionHistoryDirectoryParams = {}
): Promise<SessionHistoryDirectoryPage> {
  const sort = params.sort ?? 'updated';
  const limit = params.limit ?? DEFAULT_LIMIT;
  const offset = params.offset ?? 0;
  const perDirectory = params.sessionsPerDirectory ?? 0;
  const { matching, countsBySource, countsByStatus, directories, local, groupOf } = await collect(params);

  const buckets = new Map<string | null, SessionHistoryDirectoryRow>();
  for (const row of matching) {
    const group = groupOf(row);
    let bucket = buckets.get(group.key);
    if (!bucket) {
      bucket = {
        key: group.key ?? '',
        directory: group.key,
        projectName: group.projectName,
        sessionCount: 0,
        countsBySource: emptyCounts(SESSION_HISTORY_SOURCES),
        countsByStatus: emptyCounts(SESSION_HISTORY_STATUSES),
        providers: [],
        updatedAt: 0,
        lastPromptAt: null,
        addedAt: null,
        sessions: [],
      };
      buckets.set(group.key, bucket);
    }
    bucket.sessionCount += 1;
    bucket.countsBySource[row.source] += 1;
    bucket.countsByStatus[row.status] += 1;
    bucket.updatedAt = Math.max(bucket.updatedAt, row.updatedAt);
    bucket.lastPromptAt = maxOf(bucket.lastPromptAt, row.lastPromptAt);
    bucket.addedAt = maxOf(bucket.addedAt, row.addedAt);
    if (row.providerId && !bucket.providers.includes(row.providerId)) bucket.providers.push(row.providerId);
    // 先全收,排完再截:头 N 条必须是**排好序**的头 N 条。
    bucket.sessions.push(row);
  }

  const byRow = compareSessionHistoryRows(sort);
  const sorted = [...buckets.values()]
    .sort(compareSessionHistorySections(sort))
    .slice(offset, offset + limit)
    .map((bucket) => ({ ...bucket, sessions: perDirectory > 0 ? bucket.sessions.sort(byRow).slice(0, perDirectory) : [] }));
  return {
    rows: sorted,
    matched: buckets.size,
    countsBySource,
    countsByStatus,
    directories,
    local,
  };
}
