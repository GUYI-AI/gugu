import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessionPending, sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { forgetLostAcpSession } from '@main/core/acp/runtime-process/host';
import type { SessionConfig } from '@shared/core/sessions/session-config';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { hydrateSession } from './hydrateSession';
import { sessionRowInProject } from './session-row-in-project';
import { sessionLife } from './session-life';
import { sessionHasRecordedTurn } from '../session-timeline/service';
import { acquireForReader, closeEntry, release } from '../session-timeline/timeline-entries';
import { dropFoldedArchive } from '../session-timeline/record-timeline';
import { keepHistoryAcrossRestart } from './session-journal';

/**
 * spec session-resume:引擎侧什么都没有的会话,换一条新的引擎会话。首轮没跑完的,**照咕咕记着的那句首轮重来**;
 * 跑完过的 ❌ 不重来:那句话的工具可能有副作用(写文件、跑命令),点「重新开始」不等于同意再做一遍。
 * 新的引擎会话由这里起:撞上「引擎会话没了」的那句话还在队列里等它。
 *
 * 走到这里的只有两种会话,它们留下的是同一种状态:首轮没跑完的(建完就关、首轮本身失败),
 * 和跑完过但引擎侧那条会话后来没了的(rollout 被删、被归档)。两种都不是故障,缺的是
 * 一次尚未发生的启动 —— 报「无法加载对话」才是把可自愈的状态渲染成了故障。
 *
 * ❌ 不是「新建一条顶上」:会话 id、标题、在任务里的位置全都原样保留,用户看到的是
 * 「这句话正在重新跑」,不是一条凭空多出来的会话。
 */
export async function restartSession(
  projectId: string,
  sessionId: string
): Promise<void> {
  const row = await sessionRowInProject(projectId, sessionId);
  if (!row.config) throw new Error(`Session has no config: ${sessionId}`);

  // 时间线里已有回合的会话，不重跑首轮。
  const ran = await sessionHasRecordedTurn(sessionId);
  // 记着的首轮:优先用还留在载荷里的那份(它本来就是要投递的那句),否则用创建时记下的事实。
  const replay = ran ? undefined : row.config.initialPrompt?.trim() || row.config.firstUtterance?.trim();
  if (!ran && !replay) {
    // 新建恒带首轮之后这里够不到 —— 会走到这条的只有那批存量空壳会话。fail loud:
    // ❌ 不静默换一条新会话冒充成功(spec session-resume 底线)。
    throw new Error(
      `[session-resume] 这条会话没有可重来的首轮:${sessionId}。` +
        `它建出来时就没带第一句话(存量数据),既恢复不了也重来不了,只能删。`
    );
  }

  // providerSessionState 必须整键去掉,而不是置 undefined —— 版本化 JSON 列写的是
  // JSON.stringify 的结果,一个 `undefined` 值会连键一起消失,但显式留键更容易被下一个人
  // 误读成「有这个状态,只是空的」。
  // 跑完过的:首轮的投递载荷与欠条一起去掉,留着会被下一次首启再投一遍。
  // Finish preserving the old record before changing the only row that locates it.
  if (ran && row.providerSessionId) {
    const acquired = await acquireForReader(sessionId);
    if (!acquired.ok) throw new Error(acquired.error.message);
    try {
      if (!acquired.value.standIn) {
        const timeline = acquired.value.timeline;
        await timeline.catchUp();
        await keepHistoryAcrossRestart(sessionId, row.providerSessionId, timeline.pages());
      }
    } finally {
      release(acquired.value);
    }
  }
  const { providerSessionState: _cleared, ...kept } = row.config;
  const { initialPrompt: _prompt, initialMessageId: _owed, ...unowed } = kept;
  const rest = ran ? unowed : kept;
  // ACP replays through session-life's queue (below) only: its creation turns go too, or a session created before
  // session-life (no earlier pending row) would get them enqueued again at provision. A terminal leg's hydrate
  // reads initialPrompt.
  let nextConfig: SessionConfig;
  if (rest.type === 'acp') {
    const { initialQueue: _replayed, ...acp } = rest;
    nextConfig = acp;
  } else nextConfig = replay ? { ...rest, initialPrompt: replay } : rest;

  await db
    .update(sessions)
    .set({
      config: nextConfig,
      // sessionId 归零 = 下一次启动按「首次启动」走(hydrateSession 用的就是这把尺子)。
      providerSessionId: null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(sessions.id, sessionId));
  if (ran && row.providerSessionId) {
    // The open timeline's fold writes into the archive until it is closed: closed first, or it writes the old run back.
    // Any other fold of the session (another reader's, the index's) is closed or waited for by the drop itself.
    await closeEntry(sessionId);
    await dropFoldedArchive(sessionId);
  }
  // 重开:一次出生,经状态写入者写库、播出。只有首轮重来时有一轮在跑。
  await agentStatusWriter.restart({ sessionId, projectId }, Boolean(replay));

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId,
    // `sessionId` 清空用 `null` 而不是 `undefined` —— JSON 传输会把值为 undefined 的键整个丢掉,
    // 于是网页宿主那条上「清空」变成「什么都没说」(见 sessionChangedChannel 的抬头)。
    // `providerSessionState` 同一个坑、同一个写法(#7223 收的)。
    changes: { providerSessionState: null, providerSessionId: null },
  });

  log.info(replay ? 'restartSession: replaying the recorded first utterance' : 'restartSession: waiting for the next message', {
    sessionId,
    type: row.runtime,
  });

  // pty 在主进程这边就地重起。ACP: the replay is a new pending row (the first run's row was accepted: reusing its id
  // would be a no-op). A reconfigure first rests a run and leaves a failure, so the replay starts a fresh run on the
  // cleared provider session and is delivered once.
  if (row.runtime === 'acp') {
    // The replay is numbered by the replays already settled (accepted, failed or unknown). While this one is still in
    // flight, another 重来 (a second press, another window) is this same restart: nothing to rest, nothing to enqueue.
    // Checked right before the rest, so two concurrent calls overlap as little as possible.
    const replayId = `${sessionId}:restart:${settledReplays(sessionId)}`;
    if (db.select({ seq: sessionPending.seq }).from(sessionPending)
      .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.messageId, replayId))).get()) return;
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' });
    // The runtime's lost record still pins the missing engine session: the next start would load it again and fail the
    // same way. The engine session was replaced, so forget it (a crash teardown keeps it: reconnect goes through it).
    await forgetLostAcpSession(sessionId);
    if (replay) sessionLife().enqueue({ sessionId, messageId: replayId, text: replay, kind: 'ordinary',
      turn: { kind: 'prompt', origin: 'manual' } });
    // Started here, as the terminal leg is: the message that met the missing engine is still queued, and a caller whose
    // link dropped before this answered never asks for the start.
    else sessionLife().start(sessionId, 'retry');
  } else {
    // A terminal run Life owns rests first: its engine still holds the old provider session.
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' });
    await hydrateSession(projectId, sessionId);
  }
}

function settledReplays(sessionId: string): number {
  return db.select({ seq: sessionPending.seq }).from(sessionPending)
    .where(and(eq(sessionPending.sessionId, sessionId), inArray(sessionPending.state, ['accepted', 'failed', 'unknown']),
      like(sessionPending.messageId, `${sessionId}:restart:%`)))
    .all().length;
}
