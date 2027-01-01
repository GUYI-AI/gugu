import { sessionLife } from './session-life';
import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { projects, sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionEvents } from './session-events';
import { projectManager } from '@main/core/projects/project-manager';
import { cleanupDetachedSessions, sessionWorkspaceManager } from './session-workspace-manager';
import { log } from '@main/lib/logger';
import { adoptOpenInterval, restoredArchivalState, setSessionArchival, sessionArchivalState, serializeSessionArchival, writeSessionArchival } from './session-archival';
import { clearDetachment, detachBeforeArchive, pendingArchiveSessions, pendingDetachment } from './detached-archive';
import { restoreRetainedSession, sessionIdentityHost } from './session-identity-host';
import { archiveTimestamp, type RemovedSessionIdentity, type SessionArchivalState, type SessionArchiveInterval } from '@gugu/core/shared/sessionArchival';
import { archiveOnOtherMachine, familyOf } from './session-family';
import { mapSessionRowToSession } from './utils';
import { publishProjectVisibility } from '../projects/operations/project-visibility';
import type {
  ArchivedSessionRef,
  ArchiveOutcome,
  Session,
} from '@shared/core/sessions/sessions';
import {
  sessionChangedChannel,
  sessionCreatedChannel,
} from '@shared/core/sessions/sessionEvents';
import { summaryRuntime } from './session-row-readers';

/**
 * spec session-graph:归档的归属键是**这条会话自己**。用户看见的标签说「归档 Agent」——界面上
 * 会话列表的一行就是一个 Agent(2026-11-29 口径)——而产品动的是这条 conversation。
 *
 * 移出群和通讯录时先在云端提交归档区间，再复用同一区间停本机任务。普通归档仍可离线。
 *
 * 返回**这一次真正收走的行**(子会话在前、点名的在后;已经归档的不算):归档提示里的「撤销」按这份清单
 * 原样放回(#6083),❌ 由渲染侧自己猜范围。
 *
 * 子树按父子关系找(父会话这条边、传递、哪台机器上的都算,见 session-family),每一条走它所在机器上的单条归档
 * (owner 2026-10-01「一起收」「链路统一」):叶子先、点名的最后。别的机器上收走的行也在清单里(撤销按行所在的
 * 项目走回那台机器);够不着的机器在 `unreached` 里说出来。
 *
 * 「子会话」只有一种:**spawn 出来的**。fork 不在其中 —— `config.forkedFrom` 只是 provider transcript 血缘,
 * fork 与它的来源在所有意义上都是平行同级(owner 2026-09-11)。
 */
export async function archiveSession(
  projectId: string,
  sessionId: string,
  options: { withChildren?: boolean; skipTransportStop?: boolean; removeSocialIdentity?: boolean } = {},
  // Trusted host input only; the renderer RPC deliberately exposes just the first three arguments.
  confirmedRemoval?: RemovedSessionIdentity
): Promise<ArchiveOutcome> {
  if (confirmedRemoval) {
    if (!confirmedRemoval.userId || options.removeSocialIdentity === false) throw new Error('Invalid confirmed identity removal');
    archiveTimestamp(confirmedRemoval.removedAt);
  }
  if (options.removeSocialIdentity !== undefined && typeof options.removeSocialIdentity !== 'boolean') throw new Error('removeSocialIdentity must be a boolean');
  const [row] = await db
    .select({ archivedAt: sessions.archivedAt })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
    .limit(1);
  if (!row) throw new Error(`Session not found: ${sessionId}`);
  if (row.archivedAt && options.removeSocialIdentity === false) return { archived: [], unreached: [] };

  const { members, unreached } = options.withChildren
    ? await familyOf(sessionId)
    : { members: [], unreached: [] };
  const archived: ArchivedSessionRef[] = [];
  for (const member of members) {
    if (member.deviceId === null) {
      archived.push(...(await archiveOne(member.projectId, member.id, false, options.removeSocialIdentity)));
    } else if (await archiveOnOtherMachine(member.deviceId, member, unreached, options.removeSocialIdentity)) {
      archived.push({ projectId: member.projectId, sessionId: member.id });
    }
  }
  archived.push(...(await archiveOne(projectId, sessionId, options.skipTransportStop, options.removeSocialIdentity, confirmedRemoval)));
  return { archived, unreached };
}

/**
 * 本机的一条:状态和拒投区间一起落库,再停运行时。工作区保留;身份按显式选项处理。
 */
async function archiveOne(projectId: string, sessionId: string, skipTransportStop = false, removeSocialIdentity?: boolean, confirmedRemoval?: RemovedSessionIdentity): Promise<ArchivedSessionRef[]> {
  return serializeSessionArchival(sessionId, () => archiveOneLocked(projectId, sessionId, skipTransportStop, removeSocialIdentity, confirmedRemoval));
}

// Recover only requests that were durably prepared but never committed. Recheck after
// acquiring the session lock so a late timer cannot archive a just-restored session.
export async function retryDetachedArchives(): Promise<void> {
  for (const { projectId, sessionId } of pendingArchiveSessions()) {
    try {
      await serializeSessionArchival(sessionId, async () => {
        if (pendingDetachment(sessionId)) await archiveOneLocked(projectId, sessionId, false);
      });
    } catch (error) {
      log.warn('[session] pending detached archive could not be confirmed', { error });
    }
  }
}

// Project/automation cleanup and implicit retries leave already archived tasks alone.
async function checkAlreadyArchived(previous: import('@gugu/core/shared/sessionArchival').SessionArchivalState, requested?: boolean) {
  if (requested !== true || previous.detached) return;
  if (await sessionIdentityHost().detachmentTarget?.(previous.sessionId)) {
    throw Object.assign(new Error('agent_restore_before_detach'), { code: '55000' });
  }
}

// Complete any cloud change before stopping delivery. A retained archive is never a removal receipt.
async function prepareIdentityArchive(sessionId: string, removeSocialIdentity: boolean | undefined, permanent: boolean, confirmedRemoval?: RemovedSessionIdentity) {
  const previous = sessionArchivalState(sessionId)!;
  if (previous.archivedAt && !permanent && !confirmedRemoval && !previous.removedIdentity) {
    await checkAlreadyArchived(previous, removeSocialIdentity);
    return null;
  }
  const mustRemove = permanent || !!confirmedRemoval;
  if (!mustRemove && removeSocialIdentity === false && pendingDetachment(sessionId)) throw new Error('agent_detach_pending');
  const detached = !mustRemove && !previous.removedIdentity && removeSocialIdentity !== false
    ? await detachBeforeArchive(sessionId) : undefined;
  // No local half state: failed/offline identity removal leaves this task unarchived.
  if (confirmedRemoval && previous.removedIdentity && confirmedRemoval.userId !== previous.removedIdentity.userId) throw new Error('Removed identity does not match the archival receipt');
  const removedIdentity = previous.removedIdentity ?? (mustRemove ? await sessionIdentityHost().archive(sessionId, confirmedRemoval) : null);
  if (previous.archivedAt && !removedIdentity) return null;
  return { previous, removedIdentity, detached, mustRemove };
}

/** The outbox received a refusal after an offline restore. Never undo a later click on this task. */
export function rejectOfflineRestore(attempt: SessionArchivalState, message: string): Promise<void> {
  const { sessionId } = attempt;
  return serializeSessionArchival(sessionId, async () => {
    const current = sessionArchivalState(sessionId);
    const edge = attempt.intervals.at(-1);
    if (!current || current.archivedAt || current.revision !== attempt.revision || !edge?.restoredAt
      || current.intervals.at(-1)?.id !== edge.id || current.intervals.at(-1)?.restoredAt !== edge.restoredAt) return;
    const row = db.select({ projectId: sessions.projectId }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (row) await archiveOneLocked(row.projectId, sessionId, false, false, undefined, false, message);
  });
}

/** Caller holds serializeSessionArchival. */
export async function archiveOneLocked(projectId: string, sessionId: string, skipTransportStop: boolean, removeSocialIdentity?: boolean, confirmedRemoval?: RemovedSessionIdentity, permanent = false, restoreRefusal?: string): Promise<ArchivedSessionRef[]> {
  const [row] = await db
    .select({ runtime: sessions.runtime, archivedAt: sessions.archivedAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) return [];
  const plan = await prepareIdentityArchive(sessionId, removeSocialIdentity, permanent, confirmedRemoval);
  if (!plan) return [];
  const { previous, removedIdentity, detached, mustRemove } = plan;
  // session-life archives first: it refuses later deliveries and fails the queued rows before the flag lands.
  if (!row.archivedAt) await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'archive' });
  const archivedAt = row.archivedAt && previous.removedIdentity
    ? row.archivedAt : db.transaction(() => {
      const at = setSessionArchival(sessionId, true, detached?.archivedAt, removedIdentity, detached?.id);
      if (detached || mustRemove) clearDetachment(sessionId);
      return at;
    });

  await settleArchived(projectId, sessionId, row.runtime, archivedAt, skipTransportStop, restoreRefusal);
  if (removedIdentity) await sessionIdentityHost().release(removedIdentity);
  return row.archivedAt && previous.removedIdentity ? [] : [{ projectId, sessionId }];
}

/** What follows the archive flag landing, whoever asked for it. */
async function settleArchived(projectId: string, sessionId: string, runtime: string | null, archivedAt: string | null, skipTransportStop = false, restoreRefusal?: string): Promise<void> {
  events.emit(sessionChangedChannel, {
    sessionId,
    projectId,
    changes: { archivedAt, ...(restoreRefusal && { restoreRefusal }) },
  });
  sessionEvents._emit('session:archived', sessionId);
  await stopSessionRuntime(projectId, sessionId, runtime, skipTransportStop);
  await publishProjectVisibility(projectId);
}

/**
 * Another device archived (open interval) or restored (closed) this session in the cloud while this host could not be
 * asked. Take it over with the cloud's own interval; groups and contacts were already settled there.
 */
export async function adoptCloudArchival(sessionId: string, interval: SessionArchiveInterval): Promise<void> {
  await serializeSessionArchival(sessionId, async () => {
    const [row] = await db
      .select({ projectId: sessions.projectId, runtime: sessions.runtime, archivedAt: sessions.archivedAt })
      .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!row) return;
    // Read again under the lock: a click made since the cloud was read is newer than what it said.
    const known = sessionArchivalState(sessionId)!.intervals.find((i) => i.id === interval.id);
    if (known && (interval.restoredAt === null || known.restoredAt !== null)) return;
    if (interval.restoredAt !== null) {
      if (row.archivedAt) await restoreSessionLocked(row.projectId, sessionId, interval.restoredAt);
      return;
    }
    if (row.archivedAt) return adoptOpenInterval(sessionId, interval.id, interval.archivedAt);
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'archive' });
    const archivedAt = setSessionArchival(sessionId, true, interval.archivedAt, undefined, interval.id, false);
    clearDetachment(sessionId);
    await settleArchived(row.projectId, sessionId, row.runtime, archivedAt);
  });
}

/**
 * 恢复同一个任务;已移除的身份经宿主共用 provisioning 换成新身份。session-life 在同一把锁里把它放回(休眠,不启动运行时),
 * 排着的消息照它的规则投,dispatching 收据不重放。
 *
 * spec session-graph:会话列表那一片**没有**恢复入口(owner 2026-09-11:「程序内部可以有 restore session 的
 * 接口,但 UI 上的这个区域不需要」)。入口在**另一个区域** —— 「会话历史」面板(#6083),已归档的行从那里
 * 恢复回列表。
 *
 * ⚠️ `archivedAt: null` 只够让还挂着这条会话的 store 更新字段 —— 归档事件到达时每个窗口都已把这一行收起。
 * 所以恢复还要发一声「这一行出现了」(`sessionCreatedChannel`,带整行),每个窗口都按建会话那条路放回:
 * 点恢复的不一定是这台机器的窗口(别的机器上撤销一次跨机器的「连同子会话」,#6873 Z2 实测这台的侧栏不回来)。
 * 也**返回恢复后的那一行**,点恢复的那个窗口当场放回,❌ 等事件绕一圈。
 */
export async function restoreSession(
  projectId: string,
  sessionId: string
): Promise<Session> {
  // session-life was restored together with its archival metadata while holding the lock.
  return serializeSessionArchival(sessionId, () => restoreSessionLocked(projectId, sessionId));
}

async function restoreSessionLocked(projectId: string, sessionId: string, restoredAt?: string): Promise<Session> {
  const [row] = await db
    .select({ runtime: sessions.runtime, archivedAt: sessions.archivedAt })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)))
    .limit(1);
  if (!row) throw new Error(`Session not found: ${sessionId}`);
  const prior = sessionArchivalState(sessionId)!;
  const { removedIdentity } = prior;
  const next = prior.archivedAt ? restoredArchivalState(prior, restoredAt) : null;
  if (removedIdentity) await sessionIdentityHost().restore({ projectId, sessionId }, removedIdentity);
  // Hydrate/validate the lifecycle while the row is still archived. Commit its
  // receipts, archival interval and project visibility together before publishing.
  const commit = (commitLife: () => void = () => {}) => db.transaction((tx) => {
    if (next) writeSessionArchival(next);
    // Bringing a task back is the person touching it; every list orders by when that last happened.
    if (row.archivedAt) tx.update(sessions).set({ lastInteractedAt: new Date().toISOString() }).where(eq(sessions.id, sessionId)).run();
    tx.update(projects).set({ archivedAt: null }).where(eq(projects.id, projectId)).run();
    commitLife();
  });
  // A restore adopted from the cloud was already accepted there: nothing to submit first.
  if (next && !removedIdentity && !restoredAt) await restoreRetainedSession(next, () => sessionLife().restore(sessionId, commit));
  else if (next) await sessionLife().restore(sessionId, commit);
  else commit();
  const restored = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId,
    changes: { archivedAt: null },
  });
  const session = mapSessionRowToSession(restored, false);
  await publishProjectVisibility(projectId);
  sessionEvents._emit('session:created', session, Boolean(row.archivedAt && !removedIdentity));
  events.emit(sessionCreatedChannel, { session });
  return session;
}

/**
 * 归档时停掉任务的运行时:挂着就拆它的挂载(会话进程、它的终端、ACP 那条腿,工作区
 * 按引用计数放掉);没挂载就直接收 ACP 会话 / tmux 会话。
 *
 * 拆挂载失败只记一笔:那条路失败时自己已经把这条会话的 tmux 会话收掉了(session-workspace-manager 的兜底)。
 * 没挂载的 ACP 会话停不下来就抛 —— 一条还在跑的会话被从列表里收起,人再也点不到它,却仍在花钱。
 *
 * `skipTransportStop`:provider 从没启动过(spawn 的补偿路径),只拆挂载,不去停一个不存在的进程。
 */
async function stopSessionRuntime(
  projectId: string,
  sessionId: string,
  runtime: string | null,
  skipTransportStop = false
): Promise<void> {
  if (sessionWorkspaceManager.getSession(sessionId)) {
    const result = await sessionWorkspaceManager.teardownSession(sessionId, 'archive');
    if (!result.success) {
      log.warn('stopSessionRuntime: teardown failed', { sessionId, error: result.error.message });
    }
    return;
  }
  if (skipTransportStop) return;
  if (summaryRuntime(runtime) === 'acp') return; // stopped by session-life's archive transition (archiveOneLocked)
  const project = projectManager.getProject(projectId);
  if (project) await cleanupDetachedSessions(projectId, sessionId, project.ctx);
}
