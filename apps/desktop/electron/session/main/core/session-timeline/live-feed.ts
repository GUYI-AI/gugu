import { ask, hostAsks } from '../asks/ask';
import { askSourceSpec } from '../asks/sources';
import { readAgentQuestionRecords, rememberAgentQuestion } from '../sessions/agent-question-store';
import { deliverAgentQuestionAnswer, restoredAgentQuestion } from '../sessions/agent-question-delivery';
import { isInputEcho } from '@gugu/core/local/agent/deliveryIdentity';
import { isVisibleQueuedPrompt } from '@shared/core/sessions/visible-queued-prompt';
import { waitingPrompts } from '@shared/core/sessions/session-life';
import { type SessionRow } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { watchSessionState } from './live-permissions';
import { summaryRuntime } from '../sessions/session-row-readers';
import type { TimelineEntry } from './timeline-entries';
import { syncPending } from './asked-sync';
import type { QueuedPrompt } from '@gugu/session-core/acp/client';
import { onSessionLifeView } from '../sessions/host-session-feeds';
import { sessionLife } from '../sessions/session-life';
import { isLifeSession } from '../sessions/session-pending';
import { insertsHeard, lingeringInserts, onSessionInserts, onTurnSettled, sessionInserts } from '../sessions/session-inserts';


/** 实时流:运行时那一半(待答、排队、直播回复、终端、运行中的一轮)怎么进 timeline。 */

/**
 * 把活运行时里待答的审批接进这条时间线。
 *
 * ⚠️ **不挡住 acquire**：`replica.ready` 等的是 ACP 运行时进程那一头。读侧读的是磁盘上的记录，
 * 与那个进程活得好不好无关 —— 让它去 await，等于一个卡住的运行时进程能把「看会话内容」
 * 一起拖死。接不上就 warn 一句，时间线照常可读，只是没有审批卡（与接这条之前的行为一致）。
 */
function attachPendingRequests(entry: TimelineEntry): void {
  const read = Promise.withResolvers<void>();
  entry.liveRead = read.promise;
  // The queue above the composer: the person's waiting messages (host rows), after what an older runtime still queues.
  let runtimeQueue: QueuedPrompt[] = [];
  // Life publishes a view after every write to a session's rows, so they are read when one arrives: ❌ on every state the
  // runtime sends, which is every chunk of a reply.
  let waiting = hostWaiting(entry.conversationId);
  const syncQueue = () => entry.timeline.syncQueuedPrompts([...runtimeQueue.filter(isVisibleQueuedPrompt), ...waiting]);
  const syncInserts = () => entry.timeline.syncInserts(sessionInserts(entry.conversationId));
  // The host's feeds for this session, let go of when the entry is disposed (`stopLive`), not at their next event.
  const stops = [
    onSessionInserts((sessionId) => { if (sessionId === entry.conversationId) syncInserts(); }),
    onSessionLifeView((view) => {
      if (view.sessionId !== entry.conversationId) return;
      waiting = hostWaiting(entry.conversationId);
      syncQueue();
    }),
    onTurnSettled((sessionId, turn) => { if (sessionId === entry.conversationId) entry.timeline.syncSettledTurn(turn); }),
  ];
  const stopDeliveries = entry.stopLive;
  entry.stopLive = () => { stopDeliveries?.(); for (const stop of stops) stop(); };
  syncQueue();
  syncInserts();
  void watchSessionState(entry.conversationId, (requests, queuedPrompts, liveReply, terminals, activeTurn, runtime) => {
    if (entry.disposed) return;
    entry.runtimeRequests = requests;
    syncPending(entry);
    runtimeQueue = queuedPrompts;
    syncQueue();
    entry.timeline.syncLiveReply(liveReply ?? null);
    entry.timeline.syncTerminals(terminals);
    entry.timeline.syncActiveTurn(activeTurn ?? null);
    entry.timeline.syncRuntime(runtime ?? null);
  }, read.resolve)
    .then((watch) => {
      if (!watch) return;
      // 接上来之前这份 entry 可能已经被拆了 —— 那就当场把订阅也拆掉，❌ 别留一条没人拆的。
      if (entry.disposed) {
        watch.dispose();
        return;
      }
      entry.pendingWatch = watch;
    })
    .catch((error: unknown) => {
      read.resolve();
      log.warn('sessionTimeline: failed to watch pending permissions', {
        conversationId: entry.conversationId,
        error: String(error),
      });
    });
}

/**
 * What the session's history says of the messages sent to it goes to their owners (@@@one-echo-judgement): asked once
 * when it opens and when it is read anew, told from then on as it is read. ❌ worked out by whoever draws them.
 */
function attachDeliveries(entry: TimelineEntry): void {
  const sessionId = entry.conversationId;
  if (!isLifeSession(sessionId)) return;
  const hear = () => {
    void sessionLife().historyOpened(sessionId);
    const lingering = lingeringInserts(sessionId);
    if (!lingering.length) return;
    entry.timeline.hear(lingering).then((heard) => insertsHeard(sessionId, heard.map((one) => one.id)))
      .catch((error: unknown) => log.warn('sessionTimeline: taken messages could not be looked for', { conversationId: sessionId, error: String(error) }));
  };
  entry.stopLive = entry.timeline.onSaid((change) => {
    if (change === null) { hear(); return; }
    const { said, unsaid } = change;
    sessionLife().said(sessionId, said, unsaid);
    insertsHeard(sessionId, lingeringInserts(sessionId).flatMap((insert) => (said.some((echo) => isInputEcho(insert, echo)) ? [insert.id] : [])));
  });
  hear();
}

function hostWaiting(sessionId: string) {
  return isLifeSession(sessionId) ? waitingPrompts(sessionLife().read(sessionId)) : [];
}

/**
 * Process-bound approvals live as long as the host that asked them. One the archive brings back still pending,
 * with no such ask here, was asked by a process that is gone: nobody waits on its answer, so it is over (10-06 A/B: after B
 * restarted, the private chat's band kept 「允许 Claude 1 要装 插件探针 r1」, which nothing would ever take). The archive keeps
 * no `liveItemIds`, so the runtime's next sync cannot withdraw it either. Agent questions instead restore their
 * answer handler from the archived card and use the existing idempotent session outbox.
 */
function restoreAgentQuestions(entry: TimelineEntry, projectId: string): void {
  void import('../asks/human-tool-wait').then(({ restoreHumanToolResults }) => restoreHumanToolResults(entry.conversationId, projectId))
    .catch((error: unknown) => log.error('Human tool results could not be restored', { conversationId: entry.conversationId, error: String(error) }));
  const saved = new Map(readAgentQuestionRecords(entry.conversationId).map(item => [item.itemId, item]));
  for (const item of entry.timeline.getSettlements()) {
    if (!saved.has(item.itemId) && restoredAgentQuestion(item)) { rememberAgentQuestion(entry.conversationId, item); saved.set(item.itemId, item); }
  }
  for (const settlement of saved.values()) {
    if (settlement.state === 'cancelled') { entry.timeline.cancelSettlement(settlement.itemId); continue; }
    if (hostAsks.get(entry.conversationId)?.has(settlement.itemId)) continue;
    const restored = restoredAgentQuestion(settlement);
    if (!restored) continue;
    if (restored.answer) {
      entry.timeline.syncPendingRequests([...entry.runtimeRequests, ...[...(hostAsks.get(entry.conversationId)?.values() ?? [])].map(ask => ask.request), restored.request]);
      entry.timeline.settle({ itemId: restored.request.itemId, optionId: settlement.optionId, by: settlement.resolvedBy ?? 'owner' });
    }
    const answer = restored.answer ? Promise.resolve(restored.answer) : ask(entry.conversationId, restored.request,
      { signal: new AbortController().signal });
    deliverAgentQuestionAnswer(entry.conversationId, projectId, restored.request, restored.answerMessageId, answer);
  }
}

function withdrawOrphanHostAsks(entry: TimelineEntry): void {
  const asked = hostAsks.get(entry.conversationId);
  for (const settlement of entry.timeline.getSettlements()) {
    if (settlement.state !== 'pending' || !settlement.origin) continue;
    const source = askSourceSpec(settlement.origin.source);
    // An archived request can outlive the feature that created its source.
    if (!source || (source.raisedBy === 'host' && !asked?.has(settlement.itemId))) {
      entry.timeline.cancelSettlement(settlement.itemId);
    }
  }
}

export function attachInteractive(entry: TimelineEntry, row: SessionRow): void {
  restoreAgentQuestions(entry, row.projectId);
  attachDeliveries(entry);
  if (summaryRuntime(row.runtime) === 'acp') attachPendingRequests(entry);
  withdrawOrphanHostAsks(entry);
  if (hostAsks.has(row.id)) syncPending(entry);
}
