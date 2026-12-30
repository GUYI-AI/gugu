import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { forgetLostAcpSession } from '@main/core/acp/runtime-process/host';
import type { SessionConfig } from '@shared/core/sessions/session-config';
import { creationMessageId } from '@shared/core/sessions/session-life';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { withoutFirstLine } from './first-line';
import { hydrateSession } from './hydrateSession';
import { sessionRowInProject } from './session-row-in-project';
import { sessionLife } from './session-life';
import { acquireForReader, closeEntry, release } from '../session-timeline/timeline-entries';
import { dropFoldedArchive } from '../session-timeline/record-timeline';
import { keepHistoryAcrossRestart } from './session-journal';

/**
 * spec session-resume:引擎侧找不到会话的,换一条新的引擎会话。❌ 不重投首句:记录读不到分不清跑没跑过,
 * 那句话的工具可能有副作用(写文件、跑命令),点「继续」不等于同意再做一遍。
 *
 * ❌ 不是「新建一条顶上」:会话 id、标题、在任务里的位置全都原样保留。
 *
 * 返回:界面放回输入框(不发送)的那句首轮,它不能就此消失:还在排队、撤回来的,或什么历史都没留下的。
 */
export async function restartSession(
  projectId: string,
  sessionId: string
): Promise<string | undefined> {
  const row = await sessionRowInProject(projectId, sessionId);
  if (!row.config) throw new Error(`Session has no config: ${sessionId}`);

  // A first message still waiting has reached no engine, and the queue would send it to the new one. Words alone go back
  // to the draft instead, before the history is kept (it would hold on to their bubble). One the queue cannot give back
  // stays there, so it is not handed back as well.
  const firstId = creationMessageId({ id: sessionId, initialMessageId: row.config.initialMessageId }, 0);
  const waiting = sessionLife().read(sessionId).pending.items.find(item => item.messageId === firstId);
  if (waiting?.returnable) await sessionLife().discardRow(sessionId, firstId);

  // Finish preserving the old record before changing the only row that locates it.
  let historyKept = false;
  if (row.providerSessionId) {
    const acquired = await acquireForReader(sessionId);
    if (!acquired.ok) throw new Error(acquired.error.message);
    try {
      if (!acquired.value.standIn) {
        const timeline = acquired.value.timeline;
        await timeline.catchUp();
        historyKept = await keepHistoryAcrossRestart(sessionId, row.providerSessionId, timeline.pages());
      }
    } finally {
      release(acquired.value);
    }
  }
  // providerSessionState 整键去掉,而不是置 undefined。首轮的投递载荷与欠条一起去掉,留着会被下一次首启投出去。
  const { providerSessionState: _cleared, ...kept } = row.config;
  const rest = withoutFirstLine(kept);
  let nextConfig: SessionConfig = rest;
  if (rest.type === 'acp') {
    const { initialQueue: _dropped, ...acp } = rest;
    nextConfig = acp;
  }

  await db
    .update(sessions)
    .set({
      config: nextConfig,
      // sessionId 归零 = 下一次启动按「首次启动」走(hydrateSession 用的就是这把尺子)。
      providerSessionId: null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(sessions.id, sessionId));
  if (historyKept) {
    // The open timeline's fold writes into the archive until it is closed: closed first, or it writes the old run back.
    // Any other fold of the session (another reader's, the index's) is closed or waited for by the drop itself.
    await closeEntry(sessionId);
    await dropFoldedArchive(sessionId);
  }
  // 重开:一次出生,经状态写入者写库、播出。
  await agentStatusWriter.restart({ sessionId, projectId }, false);

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId,
    // `sessionId` 清空用 `null` 而不是 `undefined` —— JSON 传输会把值为 undefined 的键整个丢掉,
    // 于是网页宿主那条上「清空」变成「什么都没说」(见 sessionChangedChannel 的抬头)。
    // `providerSessionState` 同一个坑、同一个写法(#7223 收的)。
    changes: { providerSessionState: null, providerSessionId: null },
  });

  log.info('restartSession: waiting for the next message', { sessionId, type: row.runtime });

  // pty 在主进程这边就地重起。ACP: a reconfigure first rests a run and leaves a failure, so the start is a fresh run on
  // the cleared provider session.
  if (row.runtime === 'acp') {
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' });
    // The runtime's lost record still pins the missing engine session: the next start would load it again and fail the
    // same way. The engine session was replaced, so forget it (a crash teardown keeps it: reconnect goes through it).
    await forgetLostAcpSession(sessionId);
    // Started here, as the terminal leg is: the message that met the missing engine is still queued, and a caller whose
    // link dropped before this answered never asks for the start.
    sessionLife().start(sessionId, 'retry');
  } else {
    // A terminal run Life owns rests first: its engine still holds the old provider session.
    await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' });
    await hydrateSession(projectId, sessionId);
  }
  if (waiting) return waiting.returnable ? waiting.text : undefined;
  // A terminal row from before `firstUtterance` holds its first line only as `initialPrompt`.
  return historyKept ? undefined : row.config.firstUtterance?.trim() || row.config.initialPrompt?.trim() || undefined;
}
