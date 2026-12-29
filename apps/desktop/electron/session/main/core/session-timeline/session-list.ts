import { and, inArray, isNull, or } from 'drizzle-orm';
import {
  legacyAgentStatusWord,
  parseAgentStatus,
  parseAgentStatusDetail,
} from '@gugu/core/shared/agentStatus';
import type {
  SessionpageProjectSummary,
  SessionpageSessionsListResult,
  SessionpageSessionSummary,
} from '@gugu/session-core/session-record';
import { db } from '@main/db/client';
import { sessions, type SessionRow } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { listSessionSchedules } from '@main/core/automations/repo';
import { persistedWorkspacePath } from '@main/core/projects/utils';
import { sessionName } from '@main/core/sessions/session-name';
import { sessionParentId, sessionSpawnerId } from '@main/core/sessions/utils';
import {
  schedulesBySession,
  sessionScheduleDigest,
  type SessionSchedule,
} from '@shared/core/automations/session-schedule';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import { isImplicitSessionHomeProjectId } from '@shared/core/projects/session-home-project';
import { summaryRuntime } from '../sessions/session-row-readers';
import { nativeConversationReadSummary } from '../sessions/session-conversation-read';
import { nativeConversationListActivity } from '../sessions/session-conversation-live';
import { locateSessionRecord } from './locate';
import { takeSessionListChanges } from './session-list-changes';
import { locateRow, readLocalProjects, readSessionRows } from './session-rows';
import { readStartFailure } from './start-failures';

/** `sessionAgents`: the roster's binding of a session here, its agent and the owner's private chat with it. */
export type SessionAgents = ReadonlyMap<string, { agentId: string; chatId: string | null }>;

/** One listed session as kept: what it was read from, its row without the agent, and the row with the agent last said. */
type Kept = {
  row: SessionRow;
  project: SessionpageProjectSummary;
  summary: SessionpageSessionSummary;
  withAgent?: { binding: string; summary: SessionpageSessionSummary };
};

const kept = new Map<string, Kept>();

/**
 * 会话行上的读数过网:新字段 `status` 带基础态 + 附属态,老字段 `agentStatus` 写老版本手机认得的词
 * (spec agent-status-vocabulary)。与 `mapSessionRowToSession` 读的是同一对列、同一个解析。
 */
export function statusFieldsOf(row: SessionRow): Pick<SessionpageSessionSummary, 'agentStatus' | 'status'> {
  const status = parseAgentStatus(row.agentStatus);
  return {
    agentStatus: legacyAgentStatusWord(status),
    status: status === null ? null : { status, detail: parseAgentStatusDetail(row.agentStatusDetail, status) },
  };
}

/**
 * 没有记录可读的会话,摘要里多带两格:是哪一种(还没开起来 / 这一家没接),以及上次起它失败的原因码。
 * 各端据此在转录末尾说清楚、给「再试一次」—— ❌ 把 `unsupportedReason` 那句开发者原文摊给人看。
 */
function notStartedFacts(row: SessionRow): Pick<SessionpageSessionSummary, 'recordState' | 'startFailure'> {
  if (!locateSessionRecord({ provider: row.provider, providerSessionId: 'probe' }).supported) {
    return { recordState: 'harness-unsupported' };
  }
  let failure: string | null = null;
  try {
    failure = readStartFailure(row.id);
  } catch (error) {
    log.warn('sessionTimeline: 读起会话失败原因失败(不影响列表)', { conversationId: row.id, error: String(error) });
  }
  return { recordState: 'not-started', ...(failure ? { startFailure: failure } : {}) };
}

/** A session's row, without the agent the roster binds to it (`withAgent`). Everything it reads is in `INSTALL`. */
export function summaryOf(session: SessionRow, schedules: ReadonlyMap<string, SessionSchedule[]>): SessionpageSessionSummary {
  const location = locateRow(session);
  const cwd = session.workspaceId ? persistedWorkspacePath(session.workspaceId) : null;
  return {
    ...(cwd ? { cwd } : {}),
    conversationId: session.id,
    projectId: session.projectId,
    title: sessionName(session),
    // `harness` 报的是 provider 自己的 id：三家之外也要看得见是哪一家，
    // 而不是被折叠成一个「不支持」。
    harness: session.provider ?? 'unknown',
    runtime: summaryRuntime(session.runtime),
    ...statusFieldsOf(session),
    lastInteractedAt: session.lastInteractedAt,
    supported: location.supported,
    nativeInputVersion: 2,
    ...(session.runtime === 'acp' ? { nativeInputIdentity: true as const, nativeInputSteering: true as const } : {}),
    nativeLastMessage: nativeConversationListActivity(session.id),
    ...nativeConversationReadSummary(session.id),
    ...(location.supported ? {} : { unsupportedReason: location.reason, ...notStartedFacts(session) }),
    // 这三项库里早就有,先前没往手机端传 —— 手机上于是既没有置顶区、也认不出未读、
    // 更画不出子 agent 的谱系,而桌面侧栏三样都有。口径与 `sessions/utils.ts`
    // 逐字相同,❌ 不在这里另立一套(两套必然漂移)。
    isPinned: session.isPinned === 1,
    isPinnedToSidebar: session.isPinnedToSidebar === 1,
    unseen: session.agentStatusSeen !== 1,
    parentConversationId: sessionParentId(session),
    spawnedByConversationId: sessionSpawnerId(session),
    ...(session.config?.activitySourceLinks ? { activitySourceLinks: session.config.activitySourceLinks } : {}),
    spawnedByExtensionId: session.spawnedByExtensionId ?? null,
    bornInChatId: sessionBornInChatId(session.config),
    schedule: sessionScheduleDigest(schedules.get(session.id) ?? []),
  };
}

/** A row as a reader that is told agents gets it. The same object while its row and its binding stand. */
export function withAgent(summary: SessionpageSessionSummary, agents: SessionAgents): SessionpageSessionSummary {
  const agent = agents.get(summary.conversationId);
  return {
    ...summary,
    agent: agent ? { userId: agent.agentId.slice('user:'.length) } : null,
    // 这条会话的对话:主人和它的 agent 的私聊 —— 别的机器、手机都从这一行拿到它(任务页里 App 的 `ctx.chat`)。
    ...(agent?.chatId ? { chatId: agent.chatId } : {}),
  };
}

function told(one: Kept, agents: SessionAgents): SessionpageSessionSummary {
  const agent = agents.get(one.summary.conversationId);
  const binding = agent ? `${agent.agentId} ${agent.chatId ?? ''}` : '';
  if (one.withAgent?.binding !== binding) one.withAgent = { binding, summary: withAgent(one.summary, agents) };
  return one.withAgent.summary;
}

/** The sessions whose rows have to be read again, or `all`. */
function moved(): Set<string> | 'all' {
  const changes = takeSessionListChanges();
  if (changes === 'all') return 'all';
  const ids = changes.sessions;
  if (changes.projects.size) {
    for (const [id, one] of kept) if (changes.projects.has(one.row.projectId)) ids.add(id);
  }
  // A project that only now is listed has no kept row to find its sessions by. Unarchived only: no other is listed.
  const touched = [
    ...(changes.projects.size ? [inArray(sessions.projectId, [...changes.projects])] : []),
    ...(changes.workspaces.size ? [inArray(sessions.workspaceId, [...changes.workspaces])] : []),
  ];
  if (touched.length) {
    for (const { id } of db.select({ id: sessions.id }).from(sessions).where(and(isNull(sessions.archivedAt), or(...touched))).all()) ids.add(id);
  }
  // The name the roster gives a session is not in the database.
  for (const [id, one] of kept) if (sessionName(one.row) !== one.summary.title) ids.add(id);
  return ids;
}

/** A read that did not finish had already taken what moved: the next one reads every row, ❌ serves them as they were. */
let unread = false;

/** Reads again the rows that moved since the last ask. Returns this computer's listed projects, read as of now. */
function refresh(): SessionpageProjectSummary[] {
  const whole = unread;
  unread = true;
  const changed = moved();
  const ids = whole ? 'all' : changed;
  const projects = readLocalProjects();
  if (ids === 'all' || ids.size > 0) {
    const listed = inArray(sessions.projectId, projects.map(project => project.id));
    const rows = readSessionRows(false, ids === 'all' ? listed : and(listed, inArray(sessions.id, [...ids])));
    // Only the rows read again: ❌ every automation on the machine (archived sessions' too) per list.
    const schedules = schedulesBySession(listSessionSchedules(rows.map(({ session }) => session.id)));
    const read = rows.map(({ session, project }) => ({ row: session, project, summary: summaryOf(session, schedules) }));
    if (ids === 'all') kept.clear();
    else for (const id of ids) kept.delete(id);
    for (const one of read) kept.set(one.row.id, one);
  }
  unread = false;
  return projects;
}

/**
 * @@@session-list-projection - 这台机器的会话列表,一条会话留一行:推送、新订阅、`sessionsList`、心跳摘要读的都是
 * 这一份。只有动过的那一行重读(`@@@session-list-changes`),❌ 一处变化把整份重建一遍(每行好几条查询)。
 * 最近动过的在前,`limit` 只取前几条。`agents` 为 null = 这一份不报 agent(心跳的摘要)。
 */
export function sessionList(agents: SessionAgents | null, limit?: number): SessionpageSessionsListResult {
  const visibleProjects = refresh();
  const ordered = [...kept.values()]
    .sort((a, b) => compare(b.row.lastInteractedAt, a.row.lastInteractedAt))
    .slice(0, limit);
  const projectById = new Map<string, SessionpageProjectSummary>();
  for (const { project } of ordered) projectById.set(project.id, project);
  // 还没开过会话的项目也要列:手机新建会话只能挑这里列出的项目,刚在电脑上打开的项目 ❌ 因为没会话就看不见
  // (#6985:在手机上给一台刚加的机器开第一条会话)。只列本机项目,与侧栏同一个口径:隐式的任务工作区不算
  // 一个项目(侧栏也不列它),它只在里面有会话时随会话出现。
  for (const project of visibleProjects) {
    if (isImplicitSessionHomeProjectId(project.id)) continue;
    if (!projectById.has(project.id)) projectById.set(project.id, project);
  }
  return { projects: [...projectById.values()], sessions: ordered.map(one => agents ? told(one, agents) : one.summary) };
}

/** As SQLite orders the column: by its bytes, none last in a descending list. */
function compare(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}
