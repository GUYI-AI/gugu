import type { AskSource, Settlement, SessionTimeline, SessionpageSessionRespondRequest, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract';
import { questionAnswerError } from '@gugu/session-core/session-record';
import { readAgentQuestionRecords, rememberAgentQuestion, settleAgentQuestionRecord } from '../sessions/agent-question-store';
import { harnessQuestion } from '../sessions/agent-question-delivery';
import { sessionEvents } from '../sessions/session-events';
import { readSessionRow } from '../session-timeline/session-rows';
import { syncAsked } from '../session-timeline/asked-sync';
import type { SessionTimelineResult } from '../session-timeline/timeline-entries';
import { log } from '@main/lib/logger';
import { ASK_SOURCE_SPEC, type AskSourceSpec } from './sources';
import { registerHumanToolAsk } from './human-tool-wait';
import { askEnded, askStarted, optionOutcome, type AskOutcome } from './ask-cards';
import { hostAsks, type AskAnswer, type AskEntry } from './host-asks';
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } });

/** How a host Ask ended, for its group card. */
function outcomeOf(request: AskEntry['request'], answer: AskResult): AskOutcome {
  if (typeof answer === 'string' || answer.optionId === 'withdrawn') return { state: 'withdrawn' };
  if (answer.optionId === 'discuss') return { state: 'discuss' };
  return answer.answers ? { state: 'answered', answers: answer.answers } : optionOutcome(request.options, answer.optionId);
}

/**
 * D-31 (owner 10-06「怎么符合用户思维和操作路径怎么来」; L11 复核 67): the approvals the host asks on an agent's behalf — an
 * App install, an agent's question — kept here, per session, for a chat-UI session and a terminal one alike
 * (the owner works in Claude's TUI): on the session's timeline next to its own approvals, so whoever follows it (the phone,
 * another desktop, the private chat's band) answers it there, and `respond` settles it once (compare-and-set) and hands the
 * answer to the host. Nothing here answers for the person: there is no full-access auto-approve at this layer.
 */
export type AskResult = AskAnswer | 'withdrawn' | 'timeout' | 'unavailable';
export { hostAsks } from './host-asks';
export type { AskAnswer } from './host-asks';
let hostAskLifecycle: Array<() => void> | null = null;

/**
 * Withdraw the open Asks of one source (of one session, or of all). Explicit interruption or removal of a session withdraws
 * its agent questions, including detached ones whose card only lives in the durable record; its removal withdraws its
 * password requests too. An App install outlives both until its own deadline or its call goes away.
 */
export function withdrawAll(conversationId: string | undefined, source: AskSource): void {
  if (conversationId && source === 'agent-question') for (const item of readAgentQuestionRecords(conversationId)) {
    if (item.state === 'pending') settleAgentQuestionRecord(conversationId, item.itemId, { state: 'cancelled', optionId: null, by: null });
  }
  for (const [id, requests] of hostAsks) if (!conversationId || id === conversationId) {
    for (const entry of [...requests.values()]) if (entry.request.origin.source === source) entry.withdraw();
  }
}

/**
 * The person has spoken to the session since. A question its harness asked without waiting is answered there if it is
 * going to be, so its card is withdrawn rather than left asking a second time. Cards the agent raised through Gugu stay.
 */
export function withdrawHarnessQuestions(conversationId: string, saidAt: number): void {
  for (const item of readAgentQuestionRecords(conversationId)) {
    if (item.state !== 'pending' || !harnessQuestion(item) || (item.askedAt ?? 0) > saidAt) continue;
    const live = hostAsks.get(conversationId)?.get(item.itemId);
    if (live) live.withdraw();
    else settleAgentQuestionRecord(conversationId, item.itemId, { state: 'cancelled', optionId: null, by: null });
  }
}

/** Import the status writer lazily: its hook/window dependencies are unnecessary until an Ask opens.
 * One promise preserves start-before-end order; the source table owns the wait kind. */
let statusWriter: Promise<typeof import('@main/core/agent-status/agent-status-writer')> | null = null;
function reportHostWait(conversationId: string, id: string, open: boolean, source: AskSource): void {
  statusWriter ??= import('@main/core/agent-status/agent-status-writer');
  void statusWriter
    .then(({ agentStatusWriter }) => agentStatusWriter.reportHostWait({ sessionId: conversationId, id, open, waitKind: ASK_SOURCE_SPEC[source].waitKind }))
    .catch((error: unknown) => log.warn('sessionTimeline: the host wait was not reported', { conversationId, error: String(error) }));
}

/**
 * Ask the person, as an approval in this session: held until answered (`AskAnswer`), `timeout` once its source's deadline
 * (sources.ts) or `timeoutMs` passes, or `withdrawn` once `signal` aborts (the call it was asked for went away) — either way it
 * ends cancelled where it was shown. `unavailable`: no such session here. The session is waiting on the person meanwhile
 * (the source's wait kind: its yellow dot, the phone's alert).
 */
export function ask(
  conversationId: string,
  request: AskEntry['request'],
  options: { signal?: AbortSignal; timeoutMs?: number; onOpened?: () => void; refuse?: AskEntry['refuse'] }
): Promise<AskResult> {
  const row = readSessionRow(conversationId);
  if (!row) return Promise.resolve('unavailable');
  if (options.signal?.aborted) return Promise.resolve('withdrawn');
  if (request.origin.source === 'agent-question') rememberAgentQuestion(conversationId, request);
  const sessionGone = (sessionId: string) => { withdrawAll(sessionId, 'agent-question'); withdrawAll(sessionId, 'password'); };
  hostAskLifecycle ??= [sessionEvents.on('session:archived', sessionGone), sessionEvents.on('session:deleted', sessionGone)];
  return new Promise((resolve) => {
    let unregisterHumanTool = () => undefined as void;
    const asks = hostAsks.get(conversationId) ?? new Map<string, AskEntry>();
    hostAsks.set(conversationId, asks);
    const wait = `host-ask:${request.itemId}`;
    const aborted = (reason: 'withdrawn' | 'timeout' = 'withdrawn') => {
      if (request.origin.source === 'agent-question') settleAgentQuestionRecord(conversationId, request.itemId, { state: 'cancelled', optionId: null, by: null });
      end(reason);
    };
    const onAbort = () => aborted();
    const end = (answer: AskResult, publish = true) => {
      if (!asks.delete(request.itemId)) return;
      unregisterHumanTool();
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (asks.size === 0) hostAsks.delete(conversationId);
      reportHostWait(conversationId, wait, false, request.origin.source);
      if (publish) {
        syncAsked(conversationId);
        askEnded(conversationId, request.itemId, outcomeOf(request, answer));
      }
      resolve(answer);
    };
    const spec: AskSourceSpec = ASK_SOURCE_SPEC[request.origin.source];
    const timeoutMs = options.timeoutMs ?? spec.timeoutMs;
    const timer = timeoutMs === undefined ? null : setTimeout(() => aborted('timeout'), timeoutMs);
    timer?.unref();
    asks.set(request.itemId, { request, ...(options.refuse ? { refuse: options.refuse } : {}), answered: end, withdraw: () => aborted(), detach: () => end('withdrawn', false) });
    if (request.origin.source === 'app-install') {
      unregisterHumanTool = registerHumanToolAsk(conversationId, request.itemId);
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    reportHostWait(conversationId, wait, true, request.origin.source);
    syncAsked(conversationId);
    const { sourceLink } = (request.origin.payload ?? {}) as { sourceLink?: unknown };
    askStarted({ sessionId: conversationId, projectId: row.projectId, itemId: request.itemId,
      ...(request.questions ? { questions: request.questions } : {}), ...(typeof sourceLink === 'string' ? { sourceLink } : {}),
      ...(spec.outlivesProcess ? { outlivesProcess: spec.outlivesProcess } : {}) });
    options.onOpened?.();
  });
}

/** What an open Ask's card shows has moved on (an allowed password run is running): the same Ask, its payload patched. */
export function amend(conversationId: string, itemId: string, patch: object): void {
  const entry = hostAsks.get(conversationId)?.get(itemId);
  if (!entry) return;
  const { origin } = entry.request;
  entry.request = { ...entry.request, origin: { ...origin, payload: { ...origin.payload as object, ...patch } } };
  syncAsked(conversationId);
}

/** `respond` on a host's ask: refused (it stays asked), lost the race, or settled and handed to the host. */
export function respond(
  timeline: SessionTimeline,
  input: Extract<SessionpageSessionRespondRequest, { optionId: string }>,
  current: Settlement
): SessionTimelineResult<SessionpageSessionRespondResult> {
  const ask = hostAsks.get(input.conversationId)?.get(input.itemId);
  // Withdrawn (its clock ran out) or already answered: said as it is — 「已经不等了」 / 「已在某端回答」.
  if (!ask || current.state !== 'pending') return { ok: true, value: { accepted: false, settlement: current } };
  const answer: AskAnswer = {
    optionId: input.optionId,
    by: input.by,
    ...(input.digest ? { digest: input.digest } : {}),
  };
  const refusal = ask.refuse?.(answer);
  if (refusal) return fail('host_ask_refused', refusal);
  const note = current.options?.some(option => option.optionId === input.optionId && option.kind === 'reject_once') && input.note?.trim();
  const settled = timeline.settle({ itemId: input.itemId, optionId: input.optionId, by: input.by, ...(note ? { note } : {}) });
  if (!settled.ok) return { ok: true, value: { accepted: false, settlement: settled.existing } };
  ask.answered(answer);
  return { ok: true, value: { accepted: true, settlement: settled.settlement } };
}

export function respondQuestion(
  timeline: SessionTimeline,
  input: Exclude<SessionpageSessionRespondRequest, { optionId: string }>,
  current: Settlement,
): SessionTimelineResult<SessionpageSessionRespondResult> {
  const ask = hostAsks.get(input.conversationId)?.get(input.itemId);
  if (!ask || current.state !== 'pending') return { ok: true, value: { accepted: false, settlement: current } };
  if ('discuss' in input) {
    if (current.canDiscuss !== true) return fail('answer_invalid', 'This host question does not support discussion');
    try { settleAgentQuestionRecord(input.conversationId, input.itemId, { state: 'resolved', optionId: 'discuss', by: input.by }); }
    catch (error) { return fail('persist_failed', String(error)); }
    const settled = timeline.settle({ itemId: input.itemId, optionId: 'discuss', by: input.by });
    if (!settled.ok) return { ok: true, value: { accepted: false, settlement: settled.existing } };
    ask.answered({ optionId: 'discuss', by: input.by });
    return { ok: true, value: { accepted: true, settlement: settled.settlement } };
  }
  if ('decline' in input) {
    try { settleAgentQuestionRecord(input.conversationId, input.itemId, { state: 'cancelled', optionId: null, by: input.by }); }
    catch (error) { return fail('persist_failed', String(error)); }
    timeline.cancelSettlement(input.itemId);
    ask.answered({ optionId: 'withdrawn', by: input.by });
    return { ok: true, value: { accepted: true, settlement: timeline.getSettlements().find(s => s.itemId === input.itemId)! } };
  }
  if (current.skippable !== true && input.answers.some(answer => answer.skipped === true)) return fail('answer_invalid', 'This host question does not support skipping');
  const invalid = questionAnswerError(current.questions ?? [], input.answers);
  if (invalid) return fail('answer_invalid', invalid);
  try { settleAgentQuestionRecord(input.conversationId, input.itemId, { state: 'resolved', optionId: JSON.stringify(input.answers), by: input.by }); }
  catch (error) { return fail('persist_failed', String(error)); }
  const settled = timeline.settle({ itemId: input.itemId, optionId: JSON.stringify(input.answers), by: input.by });
  if (!settled.ok) return { ok: true, value: { accepted: false, settlement: settled.existing } };
  ask.answered({ optionId: 'answered', answers: input.answers, by: input.by });
  return { ok: true, value: { accepted: true, settlement: settled.settlement } };
}

export function resetAsks(): void {
  for (const requests of [...hostAsks.values()]) for (const entry of [...requests.values()]) { if (entry.request.origin.source === 'agent-question') entry.detach(); else entry.withdraw(); }
  for (const stop of hostAskLifecycle ?? []) stop();
  hostAskLifecycle = null;
}
