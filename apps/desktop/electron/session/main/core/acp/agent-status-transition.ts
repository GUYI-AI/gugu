import { acpFailureReason, type SessionState, type SessionSummary, type StopReason } from '@gugu/session-core/acp';
import type { AgentEvent } from '@shared/core/agents/agentEvents';

const normalStopReasons = new Set<StopReason>([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
]);

export type AcpAgentStatusAction =
  | { kind: 'event'; event: AgentEvent }
  | { kind: 'reset'; sessionId: string; projectId: string };

/**
 * 此刻 agent 在干活(谁开的工都一样),或收下还没发出去的排队 prompt。
 * 不读 `isGenerating`:它把后台也算进去,而只剩后台是 park,后台单独走 `background` 事件。
 */
function busy(summary: SessionSummary | undefined): boolean {
  if (!summary) return false;
  return agentWorking(summary) || summary.queuedPromptCount > 0;
}

/** agent 在干活;它停下时 machine 的 WorkEnded 把怎么停的写进 lastTurnOutcome / lastStopReason。 */
function agentWorking(summary: SessionSummary): boolean {
  return summary.lifecycle === 'working' || summary.lifecycle === 'cancelling';
}

/** 回合之外还在自己跑的活:后台子代理 + 后台命令。 */
function backgroundWork(summary: SessionSummary | undefined): number {
  return summary ? summary.backgroundAgentCount + summary.backgroundCommandCount : 0;
}

function eventBase(summary: SessionSummary): Omit<AgentEvent, 'type' | 'payload'> {
  return {
    providerId: summary.providerId,
    projectId: summary.projectId,
    sessionId: summary.sessionId,
    timestamp: Date.now(),
  };
}

/**
 * The error the event carries: what failed, as the failing side said it. A failed start's message also says where the
 * start stopped and how long it waited; the cause is the engine's error itself. A retry failing again is not told again
 * whatever it says (`agent-status-writer` shouldPublishReading).
 */
function errorPayload(summary: SessionSummary): AgentEvent['payload'] {
  const failure = summary.failure;
  // A start that failed is this error, whatever an earlier turn ended with.
  const message = failure?.kind === 'start-failed' ? acpFailureReason(failure.error) : summary.lastTurnError ?? failure?.message;
  return { message, modelId: summary.modelId ?? undefined };
}

type StopKind = 'stop' | 'error' | 'reset';

/** How the work that just ended ended, as WorkEnded recorded it: by itself (`stop`), cancelled (`reset`) or failed. */
export function workEndKind(sessionId: string, ended: Pick<SessionState, 'lastTurnOutcome' | 'lastStopReason'>): StopKind {
  if (ended.lastTurnOutcome === 'errored') return 'error';
  if (ended.lastTurnOutcome === 'stopped' && ended.lastStopReason === 'cancelled') return 'reset';
  if (
    ended.lastTurnOutcome === 'stopped'
    && ended.lastStopReason !== null
    && normalStopReasons.has(ended.lastStopReason)
  ) {
    return 'stop';
  }
  // machine 的 WorkEnded 必写 stopped / errored;读不到 = 摘要与 machine 对不上。响亮抛给调用方,❌ 猜一个结局。
  throw new Error(
    `ACP agent work of ${sessionId} ended without a recorded outcome `
    + `(lastTurnOutcome=${ended.lastTurnOutcome}, lastStopReason=${String(ended.lastStopReason)})`,
  );
}

/**
 * agent 刚停下,怎么停的:
 *  - 它在干活:读 WorkEnded 刚写下的结局。
 *  - 只有排队的 prompt 撑着「忙」、还没发出去就没了:没有活跑过,是重置。
 */
function stopKind(previous: SessionSummary, next: SessionSummary): StopKind {
  return agentWorking(previous) ? workEndKind(next.sessionId, next) : 'reset';
}

export function deriveAcpAgentStatusActions(
  previous: SessionSummary | undefined,
  next: SessionSummary | undefined
): AcpAgentStatusAction[] {
  if (!next) {
    if (!previous) return [];
    // An abnormal provider exit is cleaned from the live summary after its terminal error is
    // published. Keep the error projection; a disappearing errored summary is not a normal idle reset.
    return [previous.lastTurnOutcome === 'errored' ? errorAction(previous) : resetAction(previous)];
  }

  if (next.lifecycle === 'lost') {
    if (next.failure?.kind !== 'adapter-exit' || next.failure.interruptedWork === undefined) {
      return legacyIdleAdapterExit(previous, next) ? [] : [errorAction(next)];
    }
    if (next.failure.interruptedWork || !quiescent(next)) return [errorAction(next)];
    // SessionCell settles the turn before recording transport loss. Its ready snapshot can be
    // coalesced away: project the actual turn edge, never an error just because the engine left.
    if (previous && agentWorking(previous)) return liveStatusActions(previous, next);
    if (next.lastTurnOutcome === 'errored' && previous?.lastTurnOutcome !== 'errored') return [errorAction(next)];
    return [];
  }

  if (next.lifecycle === 'closed') {
    if (next.lastTurnOutcome === 'errored' && previous?.lastTurnOutcome !== 'errored') {
      // ProcessClosed follows TurnEnded(error) and changes lifecycle to closed. That cleanup
      // boundary must not downgrade the already-detected failure to a reset/idle projection.
      return [errorAction(next)];
    }
    return [resetAction(next)];
  }

  return liveStatusActions(previous, next);
}

function resetAction(summary: SessionSummary): AcpAgentStatusAction {
  return { kind: 'reset', sessionId: summary.sessionId, projectId: summary.projectId };
}

function errorAction(summary: SessionSummary): AcpAgentStatusAction {
  return { kind: 'event', event: { ...eventBase(summary), type: 'error', payload: errorPayload(summary) } };
}

function quiescent(summary: SessionSummary): boolean {
  return !busy(summary) && summary.pendingPermissionCount === 0 && summary.pendingPermissionWaits.length === 0
    && backgroundWork(summary) === 0;
}

// Old hosts did not preserve pre-close work. Keep their conservative behavior on that wire format.
function legacyIdleAdapterExit(previous: SessionSummary | undefined, next: SessionSummary): boolean {
  return next.failure?.kind === 'adapter-exit'
    && next.lastTurnOutcome === 'stopped'
    && next.lastStopReason !== null && normalStopReasons.has(next.lastStopReason)
    && quiescent(next)
    && (!previous || (previous.lifecycle === 'ready' || previous.lifecycle === 'lost') && quiescent(previous));
}

function liveStatusActions(previous: SessionSummary | undefined, next: SessionSummary): AcpAgentStatusAction[] {
  const actions: AcpAgentStatusAction[] = [];
  const event = (type: AgentEvent['type'], payload: AgentEvent['payload'] = {}): void => {
    actions.push({ kind: 'event', event: { ...eventBase(next), type, payload } });
  };

  const wasBusy = busy(previous);
  const nowBusy = busy(next);
  // 开工在前:同一次变化里出现的等待要落在这次活上(随它停下而了结),而不是落成会话级的等待。
  const started = !wasBusy && nowBusy;
  if (started) event('start');

  // 等待按请求 id 求差(可以有几条并行的请求),各自带它在等什么。
  const previousWaits = new Set((previous?.pendingPermissionWaits ?? []).map((wait) => wait.requestId));
  const nextWaits = new Set(next.pendingPermissionWaits.map((wait) => wait.requestId));
  for (const requestId of previousWaits) {
    if (!nextWaits.has(requestId)) event('wait_resolved', { waitId: requestId });
  }

  const end = wasBusy && !nowBusy && previous ? stopKind(previous, next) : null;
  appendTurnEnd(end, next, actions, event);

  // 后台数只认运行时的快照。不随 stop 一起报时单独报一次:数变了,或 reset 刚把日志里的后台清零
  // (取消只停这一轮,后台命令照跑)。
  const background = backgroundWork(next);
  if (end !== 'stop' && (background !== backgroundWork(previous) || (end === 'reset' && background > 0))) {
    event('background', { backgroundTasks: background });
  }

  // 回合的开与结束会带走日志里的等待;还挂着的请求要重新说一遍,否则权限卡还在、状态却不是 needs_user。
  const reassert = started || end !== null;
  for (const wait of next.pendingPermissionWaits) {
    if (reassert || !previousWaits.has(wait.requestId)) {
      event('wait', { waitKind: wait.waitKind, waitId: wait.requestId });
    }
  }

  return actions;
}

function appendTurnEnd(
  end: StopKind | null,
  summary: SessionSummary,
  actions: AcpAgentStatusAction[],
  event: (type: AgentEvent['type'], payload: AgentEvent['payload']) => void,
): void {
  if (end === 'stop') {
    // 结束边带上此刻的后台快照:还有后台在跑就是 park。
    event('stop', { backgroundTasks: backgroundWork(summary) });
  } else if (end === 'error') {
    event('error', errorPayload(summary));
  } else if (end === 'reset') {
    actions.push(resetAction(summary));
  }
}
