import { eq } from 'drizzle-orm';
import { isProviderSessionMissingError } from '@gugu/session-core/acp';
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionRowInProject } from './session-row-in-project';
import { getPlugin } from '../agents/plugin-registry';
import { resolveSession } from '../projects/utils';
import { mapSessionRowToSession } from './utils';
import { clearProviderSessionMissing, markProviderSessionMissing } from './mark-provider-session-missing';
import { clearProviderSessionId, setProviderSessionId } from './set-session-id';
import { sessionLife } from './session-life';
import { recordAbsent } from '../session-timeline/session-rows';
import { sessionEngine } from './session-process';

/**
 * Bring a session up for whoever asked (a page opening it, a restart, a delivery waking it). Life owns the start of a
 * session it owns: this asks Life and waits for the run to come up or fail; ACP never waits here (its page reads Life).
 */
export async function hydrateSession(
  projectId: string,
  sessionId: string,
  origin?: 'retry'
): Promise<void> {
  const row = await sessionRowInProject(projectId, sessionId);
  if (row.runtime === 'acp') return;
  try {
    await sessionLife().startAndAwait(sessionId, origin === 'retry' ? 'retry' : 'user-open');
  } catch (error) {
    // A remounted page lost its Stop receipt. The hold still blocks launch; only the host can say the pane is gone.
    if (!origin && error instanceof Error && error.message === guguCatalogReasonCode('previous-terminal')
      && await sessionEngine(sessionId) === 'gone') {
      throw new Error(guguCatalogReasonCode('previous-terminal-stopped'));
    }
    throw error;
  }
}

/**
 * A first start whose engine ended before it was up for messages. With no record written, the id claimed below names no
 * conversation: released, the next start is a first start again; kept, every retry would look for that record. A person may
 * already have typed in the terminal, and a startup prompt may have begun its turn: then the claim stands.
 */
export async function releaseUnusedClaim(sessionId: string): Promise<void> {
  const row = db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (row?.config?.type !== 'pty' || row.config.initialPrompt) return;
  if (await recordAbsent(sessionId)) await clearProviderSessionId(sessionId, sessionId);
}

/**
 * A first start whose engine ended by itself, its channel up or not. An engine that names its own sessions and takes
 * no other id (OpenCode's `ses_`) named none while the claim stands, so there is no session to resume: released, the
 * retry is a first start and sends the startup prompt. It sends it again if the engine took it and ended unreported.
 */
export async function releaseUnreportedClaim(sessionId: string): Promise<void> {
  const row = db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get();
  const names = row?.provider ? getPlugin(row.provider).behavior.sessions?.validateProviderSessionId : undefined;
  if (names && !names(sessionId)) await clearProviderSessionId(sessionId, sessionId);
}

/**
 * A resume whose engine ended by itself, with no record where a resume reads one (deleted, or only an archive is left).
 * A terminal only shows the engine's words, so the absent record is how the host learns the conversation is gone.
 */
export async function markLostRecord(sessionId: string): Promise<void> {
  const row = db.select({ providerSessionId: sessions.providerSessionId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (row?.providerSessionId && await recordAbsent(sessionId, { archived: false })) {
    await markProviderSessionMissing(sessionId, row.providerSessionId);
  }
}

/**
 * The terminal leg's process mechanism: spawn (or reattach) this session's PTY. Returns false when there is nothing to
 * spawn because the engine no longer has the session's record.
 */
export async function spawnPtySession(
  projectId: string,
  sessionId: string
): Promise<boolean> {
  const row = await sessionRowInProject(projectId, sessionId);
  // A session marked missing is still tried: session-life starts it again only on new input to check whether the
  // record is back, and a failed resume below marks it missing again.
  const mount = resolveSession(projectId, sessionId);
  if (!mount) throw new Error('Session not found');

  const isFirstSpawn = row.providerSessionId === null;

  if (isFirstSpawn) {
    // Write session_id before spawning — idempotency guard against double-hydrate.
    //
    // ⚠️ 走 `setSessionId`(会发 `session:changed`),❌ 不要退回裸 `db.update`。
    // 这一格是「这条会话要续哪个 provider 会话」,渲染进程手里也留着一份;裸写的那版里,
    // 本次 app 运行内新建的编程模式会话在渲染端**恒为空**,而记录里其实早就有值 ——
    // 记录与渲染端就此分叉,且两边都不报错(#5869)。
    const claimed = await setProviderSessionId(sessionId, sessionId);
    if (!claimed.success) {
      throw new Error(
        `session ${sessionId} could not claim its session id: ${claimed.error.type}`
      );
    }
  }

  const config = row.config;
  // A fork (born claimed: its session id is its own) forks its source on the first spawn that runs, then is a session.
  const forkSource = config?.type === 'pty' ? config.forkFromProviderSessionId : undefined;
  const opening = isFirstSpawn || forkSource !== undefined;
  const isResuming = !opening;

  try {
    await mount.sessions.startSession(
      mapSessionRowToSession(row, isResuming),
      undefined,
      isResuming,
      opening ? config?.initialPrompt : undefined,
      forkSource
    );
    // It resumed, so the record is there: a "missing" mark from an earlier start no longer holds (the ACP host does the
    // same once its session id comes back).
    if (isResuming && row.providerSessionId) await clearProviderSessionMissing(sessionId, row.providerSessionId);
    if (forkSource !== undefined && config?.type === 'pty') {
      const { forkFromProviderSessionId: _forked, ...rest } = config;
      db.update(sessions).set({ config: rest }).where(eq(sessions.id, sessionId)).run();
    }
  } catch (error) {
    if (
      row.providerSessionId &&
      isProviderSessionMissingError(error, { resumingProviderSessionId: row.providerSessionId }) &&
      (await markProviderSessionMissing(sessionId, row.providerSessionId))
    ) {
      return false;
    }
    if (isFirstSpawn) {
      // 启动没成就把刚才那笔「已启动」的账退回去。
      //
      // 上面那次预写是幂等闸(挡并发重复 spawn),记的是**认领**而不是**事实**;不退账,
      // 这条会话就永远停在「已记账、但从没真启动」——下一次打开按 isResuming 走,跳过 fresh
      // 启动路径该做的准备。真机上撞到过:codex 因为 PATH 里没有 node 起不来,一次失败就把四条
      // 会话变成砖,而后续报错离真因两级远。
      //
      // ❌ 不能改成「启动成功后才写」:那会放开幂等闸,两个并发 hydrate 都会 spawn。
      // 认领先写、失败退回,两个性质都保住。
      //
      // 退账同样经 `clearSessionId` 广播出去 —— 认领那次已经让渲染端记下了这个 id,
      // 不撤回的话它会一直以为有一条可续的 provider 会话(理由见 setSessionId 那侧的抬头)。
      //
      // ⚠️ 第二个参数是「我当初认领的是哪个 id」:spawn 要起好几秒,而 `fork-capture` 每 5 秒扫一趟,
      // 这段窗口里它完全可能把一个**真的** provider 会话 id 绑上来。无条件清空会把那条真会话抹掉,
      // 而用户什么都没做。带上期望值 ⇒ 只退自己那笔,别人写过的就留着。
      await clearProviderSessionId(sessionId, sessionId);
    }
    throw error;
  }
  return true;
}
