import { readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ptyTurnEnds } from '../sessions/pty-turn-ends';
import type { IndexSource } from '../session-index/worker';
import { and, desc, eq, isNull, type SQL } from 'drizzle-orm';
import { readProjects } from '@main/core/projects/operations/getProjects';
import { resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { agentHomesHome, mcpToolNamesOn } from '@gugu/session-core/agents/plugins';
import type { GuguToolSpelling } from '@gugu/session-core/acp';
import {
  type SessionpageProjectSummary,
  type SessionRecordLocator,
} from '@gugu/session-core/session-record';
import { getPlugin, isValidProviderId } from '@main/core/agents/plugin-registry';
import { db } from '@main/db/client';
import { sessions, projects, type SessionRow } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { summaryRuntime } from '../sessions/session-row-readers';
import { locateRecordPlace, locateSessionRecord, type SessionRecordLocation } from './locate';
import type { RecordPlace } from './record-place';
import { journalHasTurns, journalLocator } from '../sessions/session-journal';
import { sessionLife } from '../sessions/session-life';
import { sandboxConfigRoot } from '../sessions/sandbox-home';
import { isAgentActive, parseAgentStatus } from '@gugu/core/shared/agentStatus';
import { knownHarnessConfigRoots } from '@main/core/agent-hooks/harness-config-roots';

/** 会话行 → 记录在哪:读行、判运行时、找这条会话的记录与索引源。 */

// ─── 会话行 ────────────────────────────────────────────────────────────────

/**
 * 取**整行**（不是手搓投影）：写侧要的是一个真的 `Conversation`。
 * 早先这里只选了列表要显示的那几列，再把它 `as Conversation` 递给注入路径 —— 那是一句
 * 类型上的谎：注入路径哪天多读一个字段，拿到的是 undefined 而类型说它在，静默走错。
 */
export function readSessionRows(includeArchived = false, where?: SQL, limit?: number): Array<{
  session: SessionRow;
  project: SessionpageProjectSummary;
}> {
  return db
    .select({
      session: sessions,
      project: { id: projects.id, name: projects.name, path: projects.path, kind: projects.kind },
    })
    .from(sessions)
    .innerJoin(projects, eq(sessions.projectId, projects.id))
    // 归档的会话不上这张面 —— 与 `getSessions()` 同一条口径:归属键是**会话自己**那一列(spec session-graph)。
    .where(and(includeArchived ? undefined : isNull(sessions.archivedAt), where))
    .orderBy(desc(sessions.lastInteractedAt))
    .limit(limit ?? Number.MAX_SAFE_INTEGER)
    .all()
    .map(({ session, project }) => ({ session, project: projectSummary(project) }));
}

export function readLocalProjects(): SessionpageProjectSummary[] {
  return readProjects().map(({ id, name, path, kind }) => projectSummary({ id, name, path, kind }));
}

/** #609 workspace 带上 kind,手机据此把它的会话列进「任务」;项目照旧只有 id / name / path。 */
function projectSummary({ kind, ...project }: { id: string; name: string; path: string; kind?: 'project' | 'workspace' }): SessionpageProjectSummary {
  return kind === 'workspace' ? { ...project, kind } : project;
}

export function readSessionRow(conversationId: string, options: { includeArchived?: boolean } = {}): SessionRow | null {
  return (
    readSessionRows(options.includeArchived, eq(sessions.id, conversationId)).find((row) => row.session.id === conversationId)?.session ?? null
  );
}

/**
 * 这条会话的终端提问能不能从提问卡回答:终端腿,且这家声明了关掉选择器的取消键(#6798、#7035)。
 * **只在这里判**:能 ⇒ 提问结算带上 `questions`,之后手机画不画表单、写侧收不收都只看有没有 `questions`。
 */
export function remoteAnswerFor(row: SessionRow): boolean {
  if (summaryRuntime(row.runtime) !== 'pty' || !row.provider || !isValidProviderId(row.provider)) return false;
  const plugin = getPlugin(row.provider);
  return Boolean(plugin.capabilities.sessionBundle.sessionTuiQuestionAnswer);
}

/**
 * 这一家有没有咕咕托管的配置根。今天三家都是 `injectionMode: 'runtime'` ⇒ 恒为 null；
 * 声明自相矛盾时 `resolveAgentHome` 会抛 —— 那是**这一家的** descriptor 有问题，
 * 只让这一条会话变成 unsupported，❌ 不许把整张列表带走。
 */
function managedConfigRootFor(providerId: string | null): {
  root: string | null;
  problem: string | null;
} {
  const id = providerId?.trim();
  if (!id) return { root: null, problem: null };
  try {
    const bundle = getPlugin(id).capabilities.sessionBundle;
    const home = resolveAgentHome({
      providerId: id,
      injectionMode: bundle.injectionMode,
      configRoot: bundle.configRoot,
      guguHome: agentHomesHome(process.env),
      osHomeDir: process.env.HOME ?? '',
      sourceEnv: process.env,
    });
    return { root: home?.configRoot ?? null, problem: null };
  } catch (error) {
    return { root: null, problem: (error as Error)?.message ?? String(error) };
  }
}

/**
 * 会话所绑订阅连接的配置根解析器(宿主注入,与 `setSessionTimelineFactory` 同一个理由:
 * 真实现拖 electron `app` 与 db,服务层要保持能在任何 node 环境下测)。没注入 ⇒ 只在默认根里找。
 */
export type ConnectionConfigRootResolver = (providerId: string, connectionId: string) => string | null;

let connectionConfigRootOf: ConnectionConfigRootResolver | null = null;

export function setConnectionConfigRootResolver(next: ConnectionConfigRootResolver | null): void {
  connectionConfigRootOf = next;
}

/**
 * 单一目录之前(#26),非原生连接上的会话跑在连接自己的配置根上,记录写在那里;开机时已搬进用户根,
 * 之后的新内容只长在用户根里。所以连接根只排在默认根后面兜底(搬失败的那几条),❌ 排前面 —— 那样读到的是搬家时的旧副本。
 */
function connectionRootFor(row: SessionRow): string | null {
  const connectionId = pinnedConnectionId(row);
  if (!row.provider || !connectionId) return null;
  try {
    return connectionConfigRootOf?.(row.provider, connectionId) ?? null;
  } catch (error) {
    // 解析不出来只让这一条退回默认根,❌ 不许把整张会话列表带走(与 `managedConfigRootFor` 同一条理由)。
    log.warn('sessionTimeline: 连接配置根解析失败,改在默认根里找', { sessionId: row.id, error: String(error) });
    return null;
  }
}

/**
 * 会话绑的连接。绑定是启动时才落的 —— 外部 fork 出来的行(终端里 `/fork`)还没启动过就没有,
 * 而它的记录已经在源会话那条连接的根里了 ⇒ 顺着 `forkedFrom` 找最近一个落了绑定的祖先
 * (与 `resolveHarnessConnection` 继承的是同一条链)。
 */
function pinnedConnectionId(row: SessionRow): string | undefined {
  const seen = new Set<string>();
  let current: SessionRow | null = row;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const pinned = current.config?.subscriptionConnectionId;
    if (pinned) return pinned;
    const parentId: string | undefined = current.config?.forkedFrom?.sessionId;
    current = parentId ? readSessionRow(parentId) : null;
  }
  return undefined;
}

/**
 * How Gugu's tools are spelled in this session's transcript: its harness's declaration on the session's leg. A leg the
 * harness has not measured (or a runtime that is neither leg) is `unmeasured`: only the canonical `mcp__` names read.
 */
function toolSpellingFor(row: SessionRow): GuguToolSpelling {
  const leg = summaryRuntime(row.runtime);
  if (!row.provider || !isValidProviderId(row.provider) || (leg !== 'acp' && leg !== 'pty')) return { kind: 'unmeasured' };
  return mcpToolNamesOn(getPlugin(row.provider).capabilities.mcp, leg === 'acp' ? 'acp' : 'tui');
}

/** Where the row's harness keeps its records: the roots looked in, whichever session's record; a string: why none. */
function recordHomes(row: SessionRow, managedOnly: boolean) {
  // Only in its own folder, whatever it says of itself (`sandbox-home.ts`).
  if (row.config?.sandbox) return { provider: row.provider, managedConfigRoot: sandboxConfigRoot(row.id), managedOnly: true, fallbackConfigRoots: [] };
  const managed = managedConfigRootFor(row.provider);
  if (managed.problem) return managed.problem;
  const legacy = managedOnly && managed.root ? null : connectionRootFor(row);
  return {
    provider: row.provider,
    managedConfigRoot: managed.root,
    managedOnly: managedOnly && !!managed.root,
    // 这一家在本机 hook 里报过的配置目录(包装器在进程里改过的那种)排在默认根之后一起找。
    fallbackConfigRoots: [...(legacy ? [legacy] : []), ...knownHarnessConfigRoots(row.provider)],
  };
}

export function locateRow(row: SessionRow, managedOnly = false): SessionRecordLocation {
  const homes = recordHomes(row, managedOnly);
  if (typeof homes === 'string') return { supported: false, reason: homes };
  const location = locateSessionRecord({
    ...homes,
    providerSessionId: row.providerSessionId,
    recordPath: row.config?.nativeRecord?.providerSessionId === row.providerSessionId ? row.config.nativeRecord.path : undefined,
  });
  return location.supported ? { ...location, locator: { ...location.locator, toolNames: toolSpellingFor(row) } } : location;
}

/**
 * Where an ACP session's records are, for its journal to name which (`source` lines, `fold.ts`): the row's id is not
 * read, so a record the row has not caught up with, or has moved on from, is read all the same. Null: no harness record.
 */
function placeRow(row: SessionRow): RecordPlace | null {
  const homes = recordHomes(row, false);
  if (typeof homes === 'string') return null;
  const place = locateRecordPlace(homes);
  return place.supported ? { ...place.place, toolNames: toolSpellingFor(row) } : null;
}

/**
 * The agent's own record file of a session (the `.jsonl` its harness writes), or null: no such session, a harness
 * whose record is not found here, or a record kept in a database.
 */
export async function sessionRecordFile(sessionId: string) {
  const row = readSessionRow(sessionId);
  const location = row ? locateRow(row) : null;
  if (!location?.supported) return null;
  const { createSessionRecordSource } = await import('@gugu/session-core/session-record');
  const path = await createSessionRecordSource(location.locator, { readMode: 'snapshot' }).recordPath?.().catch(() => null);
  return path?.endsWith('.jsonl') ? { harness: location.locator.harness, path } : null;
}

/**
 * Is there a record under this id (by default the row's own)? `absent`: its source found none and every place it looks
 * in could be read. `unreadable`: a folder it could not open was passed over as empty. `unasked`: a harness whose record
 * is not found here, or one that names no record file. `archived`: whether an archived record counts as one written; a
 * resume does not read an archive.
 */
export async function recordState(sessionId: string, { archived = true, providerSessionId }: { archived?: boolean; providerSessionId?: string } = {}):
  Promise<'present' | 'absent' | 'unreadable' | 'unasked'> {
  const row = readSessionRow(sessionId);
  const location = row ? locateRow(providerSessionId ? { ...row, providerSessionId } : row) : null;
  if (!location?.supported) return 'unasked';
  const { locator } = location;
  const { createSessionRecordSource } = await import('@gugu/session-core/session-record');
  const path = await createSessionRecordSource(locator, archived ? { readMode: 'snapshot' } : {}).recordPath?.();
  if (path === undefined) return 'unasked';
  if (path !== null) return 'present';
  for (const folder of [...locator.roots, ...(locator.recordPath ? [dirname(locator.recordPath)] : [])]) {
    try {
      await readdir(folder, { recursive: true });
    } catch (error) {
      const { code, path: failed } = error as NodeJS.ErrnoException;
      // Only the folder itself may be missing: one inside it that went meanwhile left the rest unread.
      if (code !== 'ENOENT' || failed !== folder) return 'unreadable';
    }
  }
  return 'absent';
}

/**
 * The session opens on gugu's journal: an ACP session's turns are the journal's, whatever record its agent keeps, once it
 * holds a turn, a turn runs or a message was sent to it. The first turn is journaled only when it ends, and a message
 * sent is drawn by the timeline (`syncInserts`, `syncQueuedPrompts`): a stand-in takes neither, and would hide them.
 */
export function opensOnJournal(row: SessionRow): boolean {
  if (!row.providerSessionId && journalHasTurns(row.id)) return true;
  if (summaryRuntime(row.runtime) !== 'acp') return false;
  const status = parseAgentStatus(row.agentStatus);
  return journalHasTurns(row.id) || isAgentActive(status === null ? null : { status })
    || sessionLife().read(row.id).pending.items.length > 0;
}

/** The session has a record to read by now: a stand-in for it gives way to the timeline of that record. */
export function recordReadable(conversationId: string): boolean {
  const row = readSessionRow(conversationId);
  return row !== null && (locateRow(row).supported || opensOnJournal(row));
}

/**
 * What a session's timeline reads its records by: an ACP session's journal names them, in the place its harness keeps
 * them (`placeRow`); a pty session's is the one its row names.
 */
export function timelineRecords(row: SessionRow, location: SessionRecordLocation): { locator: SessionRecordLocator | null; place?: RecordPlace } {
  if (summaryRuntime(row.runtime) !== 'acp') return { locator: location.supported ? location.locator : null };
  const place = placeRow(row);
  return { locator: null, ...(place ? { place } : {}) };
}

export function indexSource(row: SessionRow, location: SessionRecordLocation): IndexSource {
  const acp = summaryRuntime(row.runtime) === 'acp';
  const { locator, place } = timelineRecords(row, location);
  return {
    locator,
    ...(place ? { place } : {}),
    // As the session's timeline folds it (`timeline-entries.ts`): both folds go on from one checkpoint.
    journal: acp || journalHasTurns(row.id) ? journalLocator(row.id) : null,
    ...(!acp && locator ? { hostEnds: ptyTurnEnds(row.id, locator.providerSessionId).read() } : {}),
  };
}
