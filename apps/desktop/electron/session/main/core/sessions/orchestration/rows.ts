import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';
import type { SessionSummary } from '@gugu/session-core/acp';
import { and, eq, inArray, like } from 'drizzle-orm';
import { readSessionPreview } from '@main/core/session-timeline/preview-rpc';
import {
  parseAgentStatus,
  parseAgentStatusDetail,
} from '@gugu/core/shared/agentStatus';
import { db } from '@main/db/client';
import { messages, sessions } from '@main/db/schema';
import { sessionLife } from '../session-life';
import { displayStatus } from '@shared/core/sessions/session-life';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { sessionPlatformModel } from '../platform-model-selection';
import { sessionModelFromDecision, type SessionModel } from '../session-model-fact';
import { sessionParentId, sessionSpawnerId } from '../utils';
import { taskName } from '../task-name';
import type { SessionCallerContext, SessionPreview, SessionRow, SessionSnapshot } from './types';

/**
 * 一条会话的近况:与 working 栏悬浮卡同一份投影(MessagePreview,#6357),`ended` 是最后一轮怎么收的。
 * entries 去掉给界面对位用的 id。读不到这一条的记录就照实说读不到,❌ 让整张列表失败。
 */
export async function sessionPreview(sessionId: string): Promise<SessionPreview> {
  const read = await readSessionPreview(sessionId);
  if (!read.ok) return { error: read.error };
  const { entries, ...rest } = read.value;
  return { ...rest, entries: entries.map(({ id: _id, ...entry }) => entry) };
}

/** The row's transport. `type` is nullable in the schema; pre-ACP rows are pty, same as everywhere else. */
export function transportOf(row: SessionRow): SessionRuntime {
  return row.runtime === 'acp' ? 'acp' : 'pty';
}

/**
 * 平台决策在会话**创建时**写一次、删除会话时收回，生命期内不变（`platform-model-selection` 的
 * 唯一两个写入点）。
 */
export async function sessionModel(row: SessionRow): Promise<SessionModel> {
  return sessionModelFromDecision(
    await sessionPlatformModel(row.id),
    row.config?.model ?? null,
  );
}

export async function projectSessionRows(projectId: string): Promise<SessionRow[]> {
  return db.select().from(sessions).where(eq(sessions.projectId, projectId));
}

/** `session:<id>` 是账号级地址:本机上够得着任一项目里的会话,别的机器上的由宿主转过去。 */
export async function allSessionRows(): Promise<SessionRow[]> {
  return db.select().from(sessions);
}

/** 这几个 id 里哪些是这台机器上的会话(含已归档)。 */
export async function localSessionIds(ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(inArray(sessions.id, [...new Set(ids)]));
  return rows.map((row) => row.id);
}

/**
 * The msg ids of the deliveries this session was given that start with `prefix` — what session_message's
 * reply_to_message_id may name when written short (idPrefix.ts). Read from the envelopes as stored (`msg="msg:<uuid>"`).
 */
export async function receivedMessageIds(sessionId: string, prefix: string): Promise<string[]> {
  const wanted = prefix.toLowerCase();
  if (!/^[0-9a-f-]+$/.test(wanted)) return [];
  const rows = await db.select({ content: messages.content }).from(messages)
    .where(and(eq(messages.sessionId, sessionId), like(messages.content, `%msg="msg:${wanted}%`)));
  const ids = rows.flatMap((row) => [...row.content.matchAll(/\bmsg="msg:([0-9a-f-]{36})"/gi)].map((match) => match[1]!.toLowerCase()));
  return [...new Set(ids.filter((id) => id.startsWith(wanted)))];
}

/**
 * agent 看见的 `session_id` **就是** conversation id —— 产品只有这一枚会话地址，不再有第二个 id 与它并列
 * 或需要互相翻译。graph channel 用它，宿主行关联也用它；它是主键，因此天然唯一、稳定，且对 agent 可见。
 * ❌ 别再为「产品地址」另起一列：那既造出翻译层，也造出两个 id 不一致时谁说了算的问题。
 */
export function resolveSessionRow(rows: SessionRow[], sessionId: string): SessionRow {
  const row = rows.find((candidate) => candidate.id === sessionId);
  if (!row) throw new Error('session not found on this machine — session_peers lists the sessions here (session_peers with device lists another machine\'s), a chat member is reached via message_send.');
  return row;
}

export function snapshot(
  row: SessionRow,
  summaries: Record<string, SessionSummary>,
  model: SessionModel,
  /** Outward project ids (project-public-id.ts): a session in no project group has project_id null. */
  outward: (localProjectId: string) => string | null,
): SessionSnapshot {
  const transport = transportOf(row);
  const runtime = transport === 'acp' ? (summaries[row.id] ?? null) : null;
  return { ...sessionMetadata(row, outward), model, runtime };
}

export function sessionMetadata(row: SessionRow, outward: (localProjectId: string) => string | null): Omit<SessionSnapshot, 'model' | 'runtime'> {
  const transport = transportOf(row);
  const status = parseAgentStatus(row.agentStatus);
  const remoteSpawner = row.config?.spawnedByRemote;
  return {
    session_id: row.id,
    ...(row.config?.activitySourceLinks ? { source_links: row.config.activitySourceLinks } : {}),
    spawned_by_session_id: sessionSpawnerId(row),
    ...(!row.spawnedBySessionId && remoteSpawner ? { spawned_by_device_id: remoteSpawner.deviceId } : {}),
    parent_session_id: sessionParentId(row),
    project_id: outward(row.projectId),
    title: taskName(row),
    provider_id: row.provider ?? 'unknown',
    transport,
    status: sessionStatus(row),
    detail: parseAgentStatusDetail(row.agentStatusDetail, status),
    pinned: row.isPinned === 1,
    last_active_at: row.lastInteractedAt ?? null,
  };
}

/**
 * 列表工具的默认顺序:最近活动在前(侧栏同一列 `last_interacted_at`,侧栏也按解析后的时间比)。从没交互过的排在最后。
 */
export function byLastActiveDesc(a: { session_id: string; last_active_at: string | null }, b: { session_id: string; last_active_at: string | null }): number {
  // 同一刻(含从没交互过的)按会话 id:次序稳定,翻页、跨机器合并后都一样(compareByRecentActivity)。
  const stamp = (row: typeof a) => ({ id: row.session_id, activityMs: activityMs(row.last_active_at, null) });
  return compareByRecentActivity(stamp(a), stamp(b));
}

/**
 * 一条会话在工具里的状态 = 运行时这一轴压过活动这一轴(spec agent-status-writer):
 *  - 运行时:ACP 读 session-life 的投影(displayStatus);终端腿是 spawn 起动门还开着;
 *  - 否则是状态写入者写下的那一句,用 core 的词原样给(侧栏、session_peers、手机读的是同一份)——
 *    两种腿同一个来源,❌ 从 ACP 摘要再推一遍活动,❌ 另起一套词。没有状态源就是 `null`,❌ 猜一个终态。
 * 进程在不在不是一种状态(#6546):停掉、没起的会话照样收得进 `session_message`(发送方按原会话唤醒它),
 * 所以 ❌ 由「没有运行时」推出一个 `closed`。
 */
export function sessionStatus(row: SessionRow): SessionSnapshot['status'] {
  // 归档 = 离开会话列表、只在会话历史里(#6720):行照列,状态说它已经收起,❌ 从列表里滤掉。
  if (row.archivedAt) return 'archived';
  // ACP: session-life's projection is the lifecycle axis (contract §3, the one composition point).
  if (transportOf(row) === 'acp') return displayStatus(sessionLife().status(row.id), parseAgentStatus(row.agentStatus));
  if (row.config?.spawnStartupState === 'starting') return 'starting';
  return parseAgentStatus(row.agentStatus);
}

export async function callerRow(context: SessionCallerContext): Promise<SessionRow> {
  const [row] = await db
    .select()
    .from(sessions)
    .where(
      and(eq(sessions.id, context.sessionId), eq(sessions.projectId, context.projectId))
    )
    .limit(1);
  if (!row) throw new Error('current session no longer exists');
  // No transport gate here on purpose. Being a session-page conversation is what makes these actions
  // meaningful; whether the user is looking at a panel or a terminal is not (spec capability-bundle A2).
  // Callers with no session-page conversation at all are turned away upstream, at the bridge.
  return row;
}
