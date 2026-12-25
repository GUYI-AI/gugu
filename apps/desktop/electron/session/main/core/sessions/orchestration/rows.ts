import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';
import type { SessionSummary } from '@gugu/session-core/acp';
import { and, eq, inArray, like } from 'drizzle-orm';
import { readSessionPreview } from '@main/core/session-timeline/preview-rpc';
import { parseAgentStatus, parseAgentStatusDetail } from '@gugu/core/shared/agentStatus';
import { db } from '@main/db/client';
import { messages, sessions } from '@main/db/schema';
import { sessionLife } from '../session-life';
import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge';
import { executionFromCache } from '../session-execution-fact';
import { displayStatus } from '@shared/core/sessions/session-life';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import { sessionPlatformModel } from '../platform-model-selection';
import { sessionModelFromDecision, type SessionModel } from '../session-model-fact';
import { sessionReportedModels } from '../session-reported-model';
import { sessionParentId, sessionSpawnerId } from '../utils';
import { transportOf } from '../session-row-readers';
import type { SessionCallerContext, SessionPreview, SessionRow, SessionSnapshot } from './types';

export { allSessionRows, projectSessionRows, transportOf } from '../session-row-readers';

/**
 * Share the UI preview, dropping its row keys and returning failures per session. Read once: a timeline it opens goes
 * when read, as a batch of rows opens one per child (`TimelineEntry.once`).
 */
export async function sessionPreview(sessionId: string): Promise<SessionPreview> {
  const read = await readSessionPreview(sessionId, undefined, { once: true });
  if (!read.ok) return { error: read.error };
  const { entries, ...rest } = read.value;
  return { ...rest, entries: entries.map(({ id: _id, ...entry }) => entry) };
}

export async function sessionModel(row: SessionRow): Promise<SessionModel> {
  const [decision, reported] = await Promise.all([sessionPlatformModel(row.id), sessionReportedModels([row.id])]);
  return sessionModelFromDecision(decision, row.config?.model ?? null, reported.get(row.id) ?? null);
}

function sessionExecution(row: SessionRow, model: SessionModel) {
  return executionFromCache(row.provider, model, acpAgentStatusBridge.currentLive(row.id), Date.now());
}

export function selfExecutionFields(caller: SessionRow | null, target: SessionRow, model: SessionModel, allowed: boolean) {
  return allowed && caller?.id === target.id ? { execution: sessionExecution(target, model) } : {};
}

/** Grant-bound local read: no provider dispatch, no auth reader, no on-demand runtime snapshot. */
export async function readOwnSessionExecution(sessionId: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  return row ? sessionExecution(row, await sessionModel(row)) : undefined;
}

export async function localSessionIds(ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db.select({ id: sessions.id }).from(sessions)
    .where(inArray(sessions.id, [...new Set(ids)]));
  return rows.map((row) => row.id);
}

/** Resolve a short reply id against the stored delivery envelopes. */
export async function receivedMessageIds(sessionId: string, prefix: string): Promise<string[]> {
  const wanted = prefix.toLowerCase();
  if (!/^[0-9a-f-]+$/.test(wanted)) return [];
  const rows = await db.select({ content: messages.content }).from(messages)
    .where(and(eq(messages.sessionId, sessionId), like(messages.content, `%msg="msg:${wanted}%`)));
  const ids = rows.flatMap((row) => [...row.content.matchAll(/\bmsg="msg:([0-9a-f-]{36})"/gi)].map((match) => match[1]!.toLowerCase()));
  return [...new Set(ids.filter((id) => id.startsWith(wanted)))];
}

/** The conversation key is the address used by agents and the host. */
export function resolveSessionRow(rows: SessionRow[], sessionId: string): SessionRow {
  const row = rows.find((candidate) => candidate.id === sessionId);
  if (!row) throw Object.assign(new Error('session not found on this machine — session_peers lists the sessions here (session_peers with device lists another machine\'s), a chat member is reached via message_send.'), { code: 'session_not_found' });
  return row;
}

export function snapshot(
  row: SessionRow,
  summaries: Record<string, SessionSummary>,
  model: SessionModel,
  title: string,
): SessionSnapshot {
  return { ...sessionMetadata(row, title), model, runtime: sessionState(row, summaries).runtime };
}

/** A session's state, without its name: what a stop reports, a session this home cannot name included (@@@session-outside-home). */
export function sessionState(
  row: SessionRow,
  summaries: Record<string, SessionSummary>,
): Pick<SessionSnapshot, 'session_id' | 'transport' | 'status' | 'detail' | 'runtime'> {
  const transport = transportOf(row);
  const summary = transport === 'acp' ? summaries[row.id] : undefined;
  const runtime = summary ? (({ rateLimitReadAt: _internal, ...rest }) => rest)(summary) : null;
  return { session_id: row.id, transport, status: sessionStatus(row), detail: parseAgentStatusDetail(row.agentStatusDetail, parseAgentStatus(row.agentStatus)), runtime };
}

/** The title is the caller's: a list passes the name its listing source gave (session-row-readers.ts); a read of one session by id passes `sessionName(row)`. */
export function sessionMetadata(row: SessionRow, title: string): Omit<SessionSnapshot, 'model' | 'runtime'> {
  const transport = transportOf(row);
  const status = parseAgentStatus(row.agentStatus);
  const remoteSpawner = row.config?.spawnedByRemote;
  return {
    session_id: row.id,
    ...(row.config?.activitySourceLinks ? { source_links: row.config.activitySourceLinks } : {}),
    spawned_by_session_id: sessionSpawnerId(row),
    ...(!row.spawnedBySessionId && remoteSpawner ? { spawned_by_device_id: remoteSpawner.deviceId } : {}),
    parent_session_id: sessionParentId(row),
    chat_id: sessionBornInChatId(row.config),
    title,
    provider_id: row.provider ?? 'unknown',
    transport,
    status: sessionStatus(row),
    detail: parseAgentStatusDetail(row.agentStatusDetail, status),
    ...startFailureOf(row),
    pinned: row.isPinned === 1,
    last_active_at: row.lastInteractedAt ?? null,
    created_at: row.createdAt,
  };
}

export function byLastActiveDesc(a: { session_id: string; last_active_at: string | null }, b: typeof a): number {
  // Stable session-id ties keep local and cross-device pagination in the same order.
  const stamp = (row: typeof a) => ({ id: row.session_id, activityMs: activityMs(row.last_active_at, null) });
  return compareByRecentActivity(stamp(a), stamp(b));
}

/** Runtime startup can override persisted activity. Offline sessions may still receive messages. */
export function sessionStatus(row: SessionRow): SessionSnapshot['status'] {
  // #6720 Archived rows leave the active session list but remain available to session history.
  if (row.archivedAt) return 'archived';
  return displayStatus(sessionLife().status(row.id), parseAgentStatus(row.agentStatus));
}

/** A session whose start failed stays, held for a retry: whoever spawned it reads why instead of spawning another. */
function startFailureOf(row: SessionRow): Pick<SessionSnapshot, 'start_failure'> {
  const failure = row.archivedAt || sessionLife().status(row.id).kind !== 'failed' ? null : sessionLife().startFailure(row.id);
  return failure ? { start_failure: failure } : {};
}

// Capability-bundle A2: session-page actions apply to both panel and terminal; the bridge has already rejected non-session-page callers.
export async function callerRow(context: SessionCallerContext): Promise<SessionRow> {
  const [row] = await db.select().from(sessions)
    .where(and(eq(sessions.id, context.sessionId), eq(sessions.projectId, context.projectId)))
    .limit(1);
  if (!row) throw new Error('current session no longer exists');
  return row;
}
