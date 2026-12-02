import { SESSION_DETAILS_BATCH_SIZE, SESSION_PREVIEW_CONCURRENCY } from '@gugu/session-core/session-record/contract';
import { machineOutwardProjectIds } from '../../projects/project-public-id';
import { inArray, sql } from 'drizzle-orm';
import { readAcpSessionSummaries } from '@main/core/acp/session-summary-reader';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import { familyOf, setSessionParent } from '../session-family';
import { archiveSession } from '../archiveSession';
import { sessionPlatformModels } from '../platform-model-selection';
import { sessionModelFromDecision } from '../session-model-fact';
import { sessionReportedModels } from '../session-reported-model';
import { refuseItself, sessionParentId } from '../utils';
import type {
  SessionAction,
  SessionRow,
  SessionSnapshot,
} from './types';
import {
  byLastActiveDesc,
  projectSessionRows,
  resolveSessionRow,
  sessionMetadata,
  sessionModel,
  sessionPreview,
  snapshot,
} from './rows';
import { stopSessionTransport } from '../session-transport-stop';

/**
 * 这条会话的 child = 挂在它下面的(父会话这条边,与侧栏建树同一个 `sessionParentId`;父会话可以在别的机器上)。
 * 派出去但没挂的不算:那是给人用的,`spawned_by_session_id` 只当来历报(owner 10-08)。
 */
function childrenOf(rows: SessionRow[], parentSessionId: string): SessionRow[] {
  return rows.filter((row) => sessionParentId(row) === parentSessionId);
}

async function listChildren(rows: SessionRow[], parentSessionId: string, signal?: AbortSignal): Promise<SessionSnapshot[]> {
  const summaries = await readAcpSessionSummaries();
  const outward = await machineOutwardProjectIds();
  signal?.throwIfAborted();
  const children = await Promise.all(
    childrenOf(rows, parentSessionId).map(async (row) => snapshot(row, summaries, await sessionModel(row), outward)),
  );
  return children.sort(byLastActiveDesc);
}

/** Filter children in SQLite before decoding configs; model/runtime/preview reads wait for the selected page. */
export async function childMetadata(parentSessionId: string, signal?: AbortSignal) {
  const storedConfig = sql`case when json_valid(${sessions.config}) then ${sessions.config} else '{}' end`;
  const parent = sql`coalesce(${sessions.parentSessionId}, json_extract(${storedConfig}, '$.parentRemote.sessionId'),
    case when json_extract(${storedConfig}, '$.spawnedByRemote.nested') = 1 then json_extract(${storedConfig}, '$.spawnedByRemote.sessionId') end)`;
  const rows = await db.select().from(sessions).where(sql`${parent} = ${parentSessionId}`);
  const outward = await machineOutwardProjectIds();
  signal?.throwIfAborted();
  // Schema-invalid/future config has the same null semantics as the ordinary row reader.
  return childrenOf(rows, parentSessionId).map(row => sessionMetadata(row, outward)).sort(byLastActiveDesc);
}

/** One page batch owns one sessions query, one summaries read and bounded model-KV reads. */
export async function readSessionDetails(sessionIds: readonly string[], signal?: AbortSignal) {
  if (!Array.isArray(sessionIds) || sessionIds.length > SESSION_DETAILS_BATCH_SIZE || sessionIds.some((id: unknown) => typeof id !== 'string' || !id)) {
    throw new Error(`get_many requires at most ${SESSION_DETAILS_BATCH_SIZE} session ids`);
  }
  if (!sessionIds.length) return [];
  signal?.throwIfAborted();
  const rows = await db.select().from(sessions).where(inArray(sessions.id, [...new Set(sessionIds)]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const [summaries, models, reported, outward] = await Promise.all([readAcpSessionSummaries(), sessionPlatformModels(sessionIds), sessionReportedModels(sessionIds), machineOutwardProjectIds()]);
  // Preview I/O runs on a small fixed pool inside the bounded batch (at most SESSION_PREVIEW_CONCURRENCY reads in flight,
  // never the unbounded per-row Promise.all). Serial reads gave up the overlap of file reads and parsing (#2007: ~2x slower
  // than the old unbounded fan-out on 512 KiB transcripts). Results are written by index so the order is the request's.
  const result: unknown[] = new Array(sessionIds.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < sessionIds.length; i = next++) {
      signal?.throwIfAborted();
      const id: string = sessionIds[i];
      const row = byId.get(id);
      if (!row) { result[i] = { session_id: id, preview: { error: { code: 'session_not_found', message: '这台机器上没有这条会话' } } }; continue; }
      const value = snapshot(row, summaries, sessionModelFromDecision(models.get(id), row.config?.model ?? null, reported.get(id) ?? null), outward);
      if (row.archivedAt) { result[i] = value; continue; }
      try { result[i] = { ...value, preview: await sessionPreview(id) }; }
      catch (error) { result[i] = { ...value, preview: { error: { code: 'preview_failed', message: error instanceof Error ? error.message : String(error) } } }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SESSION_PREVIEW_CONCURRENCY, sessionIds.length) }, worker));
  return result;
}

async function stopTargetSession(target: SessionRow, signal?: AbortSignal): Promise<SessionSnapshot> {
  signal?.throwIfAborted();
  await stopSessionTransport(target);
  const { withdrawAll } = await import('../../asks');
  withdrawAll(target.id, 'agent-question');
  signal?.throwIfAborted();
  // #6095 —— 回执要是 stop **之后**的状态。两件事让它成立:
  //   ① transport 那一步已经把「被打断」经状态写入者落了库(pty 在 stopSession 里、ACP 在
  //      stopSessionTransport 里),所以这里重读的行不是调用瞬间的旧快照;
  //   ② summaries 要读**真的那一份**。此前这里传 `{}`,于是 ACP 会话 stop 完永远回
  //      `unknown` —— 那不是一个读数,是「我没读」披着读数的皮,而一毫秒后的 `session_get`
  //      会对同一条会话给出另一个答案。
  const [fresh, summaries] = await Promise.all([
    projectSessionRows(target.projectId),
    readAcpSessionSummaries(),
  ]);
  const refreshed = fresh.find((row) => row.id === target.id);
  signal?.throwIfAborted();
  if (!refreshed) throw new Error('session disappeared after stop');
  return snapshot(refreshed, summaries, await sessionModel(refreshed), await machineOutwardProjectIds());
}

async function archiveTargetSession(
  target: SessionRow,
  action: Extract<SessionAction, { action: 'archive' }>,
  signal?: AbortSignal,
) {
  // spec session-graph:agent 收起会话只有归档,走人在会话页点的同一个 `archiveSession`(范围 =
  // 确认框里那个「连同子会话」勾选),人能在会话历史里恢复。归档不删 task 也不删工作目录,所以没有
  // 「工作目录不许一个 task 都不剩」那道闸。❌ 给 agent 删除:删除永久、撤不回来,只归人(owner 2026-09-28)。
  // with_children is that box; with live children under the target it has no default (archiving only the parent leaves them running without it).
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
    session_id: target.id,
    archived: true,
    with_children: withChildren,
    // 清单是这一次真正收走的行(含别的机器上的),点名的那条在最后。
    children_archived: archived.length - 1,
    // 够不着的机器上由这棵树派出去的 child 原样留着,要说出来。
    ...(unreached.length > 0 ? { not_reached: unreached.map((machine) => machine.detail) } : {}),
  };
}

/** 指名一条会话的动作。发起方在别的机器上时 session_id 必须给(children 省略 = 这台上挂在它下面的那些)。 */
export async function runTargetAction(
  caller: SessionRow | RemoteSessionCaller,
  action: Extract<SessionAction, { action: 'children' | 'get' | 'stop' | 'archive' | 'set_parent' }>,
  rows: SessionRow[],
  signal?: AbortSignal,
): Promise<unknown> {
  const local = 'projectId' in caller ? caller : null;
  const callerSessionId = 'projectId' in caller ? caller.id : caller.sessionId;

  // 父会话可以在别的机器上(它派来、挂在它下面的 child 在这台):这里只按 id 查,存不存在由发起方那边先问过。
  if (action.action === 'children') return listChildren(rows, action.session_id ?? callerSessionId, signal);

  if (action.session_id === undefined && !(action.action === 'get' && local)) {
    throw new Error(`${action.action} needs session_id`);
  }
  const target = action.session_id === undefined ? local! : resolveSessionRow(rows, action.session_id);
  if (action.action !== 'get' && action.action !== 'set_parent') refuseItself(action.action, target.id, callerSessionId);

  if (action.action === 'set_parent') {
    signal?.throwIfAborted();
    const { parent_session_id, not_reached } = await setSessionParent(target.id, action.parent_session_id);
    return {
      session_id: target.id,
      parent_session_id,
      ...(not_reached.length > 0 ? { not_reached } : {}),
    };
  }

  if (action.action === 'get') {
    const summaries = await readAcpSessionSummaries();
    signal?.throwIfAborted();
    return { ...snapshot(target, summaries, await sessionModel(target), await machineOutwardProjectIds()), preview: await sessionPreview(target.id) };
  }

  if (action.action === 'stop') return stopTargetSession(target, signal);

  if (action.action === 'archive') return archiveTargetSession(target, action, signal);

  // 不认识的动作名当场拒绝:没有落空的默认分支(此前落空的是 wait,删掉以后不能让归档接手)。
  throw new Error(`${(action as { action: string }).action} is not a session action`);
}
