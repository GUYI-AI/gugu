import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { resolveSession } from '@main/core/projects/utils';
import { cancelAppSessionCalls } from './app-session-calls';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { killTmuxSession, listTmuxSessionNames, makeTmuxSessionName } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { sessionsAliveInTmux } from '@main/core/sessions/session-process';
import { sessionLife } from './session-life';
import { projectSessionRows } from './session-row-readers';
import { lifeOwns } from './session-pending';
import type { SessionRow, SessionStopReason } from './orchestration/types';

export async function stopSessionTransport(target: SessionRow, reason: SessionStopReason = 'user-stop'): Promise<void> {
  if (lifeOwns(target)) {
    // The terminal leg has no runtime stop entry of its own to withdraw its App calls, as ACP does.
    if (target.runtime === 'pty') cancelAppSessionCalls(target.id);
    // session-life owns the stop: an idle-reap is declined by Life itself when the session is not free.
    await sessionLife().interrupt(target.id, { k: 'interrupt', reason });
    // An engine left running in tmux by the process before is no run of Life's: dormant Life has nothing to stop.
    if (target.runtime === 'pty') await stopUnattachedTmuxSession(target);
    // 状态桥要等下一次摘要推送才看得到这条会话没了;回执 ❌ 抢在它前面读到旧的 working(#6095 的 ACP 面)。
    // 停这一端自己把「被打断」交给写入者(与终端腿 stopSession 同一个写口),桥随后那一次是空操作。
    await agentStatusWriter.settleSessionExited({ sessionId: target.id, projectId: target.projectId });
  } else {
    // ACP cancels at its runtime stop/cancel entry. The terminal leg has no such
    // client, so withdraw this task's App calls before stopping its process here.
    cancelAppSessionCalls(target.id);
    // 终端挂在这条会话的挂载下:没挂着 ⇒ 本进程里没有这条会话的终端,没有东西可停。
    // ❌ 为了停去挂载:挂载(连已挂载的快路径在内)会广播 session:provisioned,渲染层据此把会话准备起来、
    // 复原标签、按原会话把进程拉起来 —— 停了等于重启(#4377 mac1 实测:停后 0.1 s 内 `--resume` 重生)。
    const mounted = resolveSession(target.projectId, target.id);
    if (mounted?.sessions.ownsSession(target.id)) await mounted.sessions.stopSession(target.id);
    else await stopUnattachedTmuxSession(target);
  }
  // 停在启动途中:起动门随之关上 —— 停掉的会话不是「再等等就好」。
  if (target.config?.spawnStartupState === 'starting') await setSpawnStartupState(target.id, 'ready');
}

/**
 * 没挂载的会话,引擎仍可能在 tmux 里跑:账号进程重启后接回是懒的,还没被叫到的会话宿主手里没有它。
 * 按 tmux 列表(与接回同一个判据)找到就杀,并照常落「被打断」。❌ 当成「没有东西可停」回成功,让 tmux 里的引擎照跑
 * (10-08 三例:e2143d72、9cad5445、38b46f1a)。当前项目设置不能证明旧引擎是否还活着:设置可能已改,项目也可能尚未打开。
 * 与接回和回收扫描一样,只认咕咕自己的 tmux 套接字里的实际会话。
 */
async function stopUnattachedTmuxSession(target: SessionRow): Promise<void> {
  const ctx = new LocalExecutionContext();
  if (!sessionsAliveInTmux(await listTmuxSessionNames(ctx)).has(target.id)) return;
  await killTmuxSession(ctx, makeTmuxSessionName(makePtySessionId(target.projectId, target.id, target.id)));
  await agentStatusWriter.settleSessionExited({ sessionId: target.id, projectId: target.projectId });
}

export async function setSpawnStartupState(
  sessionId: string,
  state: 'starting' | 'ready',
): Promise<void> {
  const [row] = await db
    .select({ config: sessions.config })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row?.config) throw new Error(`spawned session ${sessionId} has no config`);
  const nextConfig = { ...row.config };
  if (state === 'starting') nextConfig.spawnStartupState = 'starting';
  else delete nextConfig.spawnStartupState;
  await db
    .update(sessions)
    .set({ config: nextConfig })
    .where(eq(sessions.id, sessionId));
}

/** A person's stop from the task page: the one stop path, so the status writer hears it too. A side chat has no row: its entry only. */
export async function stopSessionByPerson(sessionId: string): Promise<void> {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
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
