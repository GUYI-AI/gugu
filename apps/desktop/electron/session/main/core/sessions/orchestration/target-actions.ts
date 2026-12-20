import { SESSION_DETAILS_BATCH_SIZE, SESSION_PREVIEW_CONCURRENCY, type RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import { inArray, sql } from 'drizzle-orm';
import { readAcpSessionSummaries } from '@main/core/acp/session-summary-reader';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { familyOf, setSessionParent } from '../session-family';
import { archiveSession } from '../archiveSession';
import { sessionPlatformModels } from '../platform-model-selection';
import { sessionModelFromDecision } from '../session-model-fact';
import { sessionReportedModels } from '../session-reported-model';
import { refuseItself, sessionParentId } from '../utils';
import { listedSessionRows } from '../session-row-readers';
import { birthChatSeat, localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import type { SessionAction, SessionRow, SessionSnapshot } from './types';
import {
  byLastActiveDesc,
  projectSessionRows,
  resolveSessionRow,
  selfExecutionFields,
  sessionMetadata,
  sessionModel,
  sessionPreview,
  sessionState,
  snapshot,
} from './rows';
import { stopSessionTransport } from '../session-transport-stop';
import { SessionOutsideHomeError, sessionName } from '@main/core/sessions/session-name';

/** The parent relation defines children, including a parent on another device. */
// Owner 10-08: sessions merely dispatched by this agent do not belong to its child tree. Report the spawner as provenance only.
function childrenOf(rows: SessionRow[], parentSessionId: string): SessionRow[] {
  return rows.filter((row) => sessionParentId(row) === parentSessionId);
}

async function listChildren(rows: SessionRow[], parentSessionId: string, signal?: AbortSignal): Promise<SessionSnapshot[]> {
  const summaries = await readAcpSessionSummaries();
  signal?.throwIfAborted();
  const children = await Promise.all(
    // Through the one listing source: a child this home cannot name is in no list (@@@session-outside-home).
    listedSessionRows(childrenOf(rows, parentSessionId)).map(async ({ row, name }) => snapshot(row, summaries, await sessionModel(row), name)),
  );
  return children.sort(byLastActiveDesc);
}

/** Filter children in SQLite before decoding configs; model/runtime/preview reads wait for the selected page. */
export async function childMetadata(parentSessionId: string, signal?: AbortSignal) {
  const storedConfig = sql`case when json_valid(${sessions.config}) then ${sessions.config} else '{}' end`;
  const parent = sql`coalesce(${sessions.parentSessionId}, json_extract(${storedConfig}, '$.parentRemote.sessionId'),
    case when json_extract(${storedConfig}, '$.spawnedByRemote.nested') = 1 then json_extract(${storedConfig}, '$.spawnedByRemote.sessionId') end)`;
  const rows = await db.select().from(sessions).where(sql`${parent} = ${parentSessionId}`);
  signal?.throwIfAborted();
  // Schema-invalid/future config has the same null semantics as the ordinary row reader.
  return listedSessionRows(childrenOf(rows, parentSessionId)).map(({ row, name }) => sessionMetadata(row, name)).sort(byLastActiveDesc);
}

/** One page batch owns one sessions query, one summaries read and bounded model-KV reads. */
export async function readSessionDetails(sessionIds: unknown, signal?: AbortSignal) {
  if (!Array.isArray(sessionIds) || sessionIds.length > SESSION_DETAILS_BATCH_SIZE
    || !sessionIds.every((id: unknown): id is string => typeof id === 'string' && id.length > 0)) {
    throw new Error(`get_many requires at most ${SESSION_DETAILS_BATCH_SIZE} session ids`);
  }
  if (!sessionIds.length) return [];
  signal?.throwIfAborted();
  const rows = await db.select().from(sessions).where(inArray(sessions.id, [...new Set(sessionIds)]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const [summaries, models, reported] = await Promise.all([readAcpSessionSummaries(), sessionPlatformModels(sessionIds), sessionReportedModels(sessionIds)]);
  // Bound preview I/O and write by index to retain request order.
  const result: unknown[] = new Array(sessionIds.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < sessionIds.length; i = next++) {
      signal?.throwIfAborted();
      const id: string = sessionIds[i];
      const row = byId.get(id);
      if (!row) { result[i] = { session_id: id, preview: { error: { code: 'session_not_found', message: '这台机器上没有这条会话' } } }; continue; }
      // One session by id: one this home cannot name fails as its own item, the batch goes on (@@@session-outside-home).
      let title: string;
      try { title = sessionName(row); }
      catch (error) { if (!(error instanceof SessionOutsideHomeError)) throw error; result[i] = { session_id: id, preview: { error: { code: error.code, message: error.message } } }; continue; }
      const value = snapshot(row, summaries, sessionModelFromDecision(models.get(id), row.config?.model ?? null, reported.get(id) ?? null), title);
      if (row.archivedAt) { result[i] = value; continue; }
      try { result[i] = { ...value, preview: await sessionPreview(id) }; }
      catch (error) { result[i] = { ...value, preview: { error: { code: 'preview_failed', message: error instanceof Error ? error.message : String(error) } } }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SESSION_PREVIEW_CONCURRENCY, sessionIds.length) }, worker));
  return result;
}

/**
 * Stop always stops, a session this Gugu home cannot name included (@@@session-outside-home: it may still run after its
 * roster record was removed by another process). Its result is the session's state after the stop, and no name.
 */
async function stopTargetSession(target: SessionRow, signal?: AbortSignal): Promise<ReturnType<typeof sessionState>> {
  signal?.throwIfAborted();
  await stopSessionTransport(target);
  const { withdrawAll } = await import('../../asks');
  withdrawAll(target.id, 'agent-question');
  signal?.throwIfAborted();
  // #6095 Stop writes its outcome before this read. A cached runtime summary could otherwise return the pre-stop state.
  // Report persisted state and summaries after the transport stops.
  const [fresh, summaries] = await Promise.all([projectSessionRows(target.projectId), readAcpSessionSummaries()]);
  const refreshed = fresh.find((row) => row.id === target.id);
  signal?.throwIfAborted();
  if (!refreshed) throw new Error('session disappeared after stop');
  return sessionState(refreshed, summaries);
}

export async function runTargetAction(
  caller: SessionRow | RemoteSessionCaller,
  action: Extract<SessionAction, { action: 'children' | 'get' | 'stop' | 'archive' | 'set_parent' }>,
  rows: SessionRow[],
  signal?: AbortSignal,
  executionSelf = false,
): Promise<unknown> {
  const local = 'projectId' in caller ? caller : null;
  const callerSessionId = 'projectId' in caller ? caller.id : caller.sessionId;
  const actionName = action.action;
  // The parent can live on another machine. Its children here are looked up by ID, without requiring a local parent row.
  if (actionName === 'children') return listChildren(rows, action.session_id ?? callerSessionId, signal);
  const target = action.session_id === undefined
    ? (actionName === 'get' ? local : null)
    : resolveSessionRow(rows, action.session_id);
  if (!target) throw new Error(`${actionName} needs session_id`);
  if (actionName !== 'get' && actionName !== 'set_parent') refuseItself(actionName, target.id, callerSessionId);

  switch (actionName) {
    case 'set_parent': {
      signal?.throwIfAborted();
      const { parent_session_id, not_reached } = await setSessionParent(target.id, action.parent_session_id);
      return { session_id: target.id, parent_session_id, ...(not_reached.length > 0 ? { not_reached } : {}) };
    }
    case 'get': {
      // One session by id: refused with session_outside_home when this home cannot name it (@@@session-outside-home).
      const title = sessionName(target);
      const summaries = await readAcpSessionSummaries();
      signal?.throwIfAborted();
      const model = await sessionModel(target);
      return { ...snapshot(target, summaries, model, title), ...await chatSeatOf(target), preview: await sessionPreview(target.id),
        ...selfExecutionFields(local, target, model, executionSelf) };
    }
    case 'stop':
      return stopTargetSession(target, signal);
    case 'archive': {
      // With live children the caller must choose the scope explicitly.
      // Archiving is reversible in session history and leaves tasks and directories intact. Owner 2026-09-28 reserved irreversible deletion for the person.
      if (action.with_children === undefined) {
        const { members } = await familyOf(target.id);
        if (members.length > 0) throw new Error(`session has ${members.length} child session(s): pass with_children=true to archive them with it, or with_children=false to archive only this one and leave them running, no longer listed under it`);
      }
      signal?.throwIfAborted();
      const withChildren = action.with_children === true;
      const { archived, unreached } = await archiveSession(target.projectId, target.id, { withChildren, removeSocialIdentity: action.remove_social_identity });
      signal?.throwIfAborted();
      if (archived.length === 0) throw new Error('session is already archived');
      return {
        session_id: target.id, archived: true, with_children: withChildren,
        children_archived: archived.length - 1,
        // Children on unreachable machines stay untouched, and must be reported.
        ...(unreached.length > 0 ? { not_reached: unreached.map((machine) => machine.detail) } : {}),
      };
    }
    default:
      throw new Error(`${actionName} is not a session action`);
  }
}

/**
 * Whether the session's agent sits in the chat session_get reports, read from the same roster facts its opening context
 * reads: a session created in a group is not seated there until the join succeeds.
 */
async function chatSeatOf(target: SessionRow): Promise<Pick<SessionSnapshot, 'chat_membership' | 'chat_join_failure'>> {
  const bornIn = sessionBornInChatId(target.config);
  if (!bornIn) return {};
  const seat = birthChatSeat(await localAgentForSession(target.id, process.env), bornIn);
  if (!seat || seat.chatId !== bornIn) return { chat_membership: 'unconfirmed' };
  return { chat_membership: seat.membership, ...(seat.joinFailure ? { chat_join_failure: seat.joinFailure } : {}) };
}
