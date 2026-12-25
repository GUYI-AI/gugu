import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { previousPiRecord } from './previous-pi-record';
import { setProviderSessionId } from './set-session-id';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { cancelAppSessionCalls } from './app-session-calls';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { killTmuxSession, listTmuxSessionNames, makeTmuxSessionName } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { sessionsAliveInTmux } from '@main/core/sessions/session-process';
import { sessionLife } from './session-life';
import { projectSessionRows } from './session-row-readers';
import type { SessionRow, SessionStopReason } from './orchestration/types';

export async function stopSessionTransport(target: SessionRow, reason: SessionStopReason = 'user-stop'): Promise<void> {
  // The terminal leg has no runtime stop entry of its own to withdraw its App calls, as ACP does.
  if (target.runtime === 'pty') cancelAppSessionCalls(target.id);
  // session-life owns the stop: an idle-reap is declined by Life itself when the session is not free.
  await sessionLife().interrupt(target.id, { k: 'interrupt', reason });
  // An engine left running in tmux by the process before is no run of Life's: dormant Life has nothing to stop.
  if (target.runtime === 'pty') await stopUnattachedTmuxSession(target);
  // 状态桥要等下一次摘要推送才看得到这条会话没了;回执 ❌ 抢在它前面读到旧的 working(#6095 的 ACP 面)。
  // 停这一端自己把「被打断」交给写入者(与终端腿 stopSession 同一个写口),桥随后那一次是空操作。
  await agentStatusWriter.settleSessionExited({ sessionId: target.id, projectId: target.projectId,
    ...(reason === 'user-stop' ? { byPerson: true as const } : {}) });
}

/**
 * 没挂载的会话,引擎仍可能在 tmux 里跑:账号进程重启后接回是懒的,还没被叫到的会话宿主手里没有它。
 * 按 tmux 列表(与接回同一个判据)找到就杀,并照常落「被打断」。❌ 当成「没有东西可停」回成功,让 tmux 里的引擎照跑
 * (10-08 三例:e2143d72、9cad5445、38b46f1a)。当前项目设置不能证明旧引擎是否还活着:设置可能已改,项目也可能尚未打开。
 * 与接回和回收扫描一样,只认咕咕自己的 tmux 套接字里的实际会话。
 */
async function stopUnattachedTmuxSession(target: SessionRow): Promise<void> {
  const ctx = new LocalExecutionContext();
  const alive = async () => sessionsAliveInTmux(await listTmuxSessionNames(ctx)).has(target.id);
  if (!(await alive())) return;
  const error = await killTmuxSession(ctx, makeTmuxSessionName(makePtySessionId(target.projectId, target.id, target.id)));
  // The engine may exit between list and kill. Only a confirmed absence lets the caller record an exit.
  if (await alive()) throw error ?? new Error('Terminal is still running after stop');
}

/** A person's stop from the task page: the one stop path, so the status writer hears it too. A side chat has no row: its entry only. */
export async function stopSessionByPerson(sessionId: string, confirmedVersion?: number): Promise<void> {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  const isPi = row?.provider === 'pi' && row.runtime === 'pty';
  if (confirmedVersion != null && !isPi) throw new Error('The terminal changed');
  if (isPi) {
    const life = sessionLife().read(sessionId);
    if (life.awaitsPerson && life.failure?.message === guguCatalogReasonCode('previous-terminal')) {
      const path = await previousPiRecord(row);
      if (!path && confirmedVersion !== life.version) throw new Error('PiContextLoss:' + life.version);
      if (sessionLife().read(sessionId).version !== life.version) throw new Error('The terminal changed');
      await stopSessionTransport(row);
      // A confirmed fresh start must not send Pi a stale --session path. Never erase a newer hook binding.
      if (row.providerSessionId !== (path ?? sessionId)
        && !(await setProviderSessionId(sessionId, path ?? sessionId, row.providerSessionId)).success) throw new Error('The session changed');
      return;
    } else if (confirmedVersion != null) throw new Error('The terminal changed');
  }
  if (row) await stopSessionTransport(row);
  else await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'user-stop' });
}

export async function stopExactSessionpageSession(target: {
  projectId: string;
  sessionId: string;
  reason?: SessionStopReason;
}): Promise<boolean> {
  const rows = await projectSessionRows(target.projectId);
  const session = rows.find((row) =>
    row.id === target.sessionId && row.projectId === target.projectId
  );
  if (!session) return false;
  await stopSessionTransport(session, target.reason);
  return true;
}
