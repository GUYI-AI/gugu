/** Agent questions are user state, not a disposable transcript cache. Commit before showing or delivering. */
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import type { PendingRequest, Settlement } from '@gugu/session-core/session-record';
import { restoredAgentQuestion } from './agent-question-delivery';
import { log } from '@main/lib/logger';
import { activitySignal } from '../activity/signals';
import { parseQuestionAnswers } from '@gugu/session-core/session-record/question-answer';
import { askEnded, cardResult, type AskCardRecord, type AskOutcome } from '../asks/ask-cards';
import { publicQuestionCard } from './agent-question-model';
import { homePath } from '@gugu/core/local/state/localData';

const changes = new Set<() => void>();
export function onAgentQuestionRecordsChanged(listener: () => void): () => void { changes.add(listener); return () => { changes.delete(listener); }; }

function file(sessionId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Invalid question session ID');
  return homePath(resolveGuguHome(), 'agent-questions', `${sessionId}.json`);
}
export function readAgentQuestionRecords(sessionId: string): Settlement[] {
  let text: string;
  try { text = readFileSync(file(sessionId), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const data = JSON.parse(text) as { version: number; items: Settlement[] };
  // Version 1 kept the same records under `host: { kind, payload }`; version 2 names it `origin: { source, payload }`.
  // The upgrade is that rename only: answered, pending and withdrawn cards all keep their state and delivery payload.
  const upgrading = data.version === 1 && Array.isArray(data.items);
  if (upgrading) {
    data.version = 2;
    data.items = (data.items as Array<Settlement & { host?: { kind: Settlement['origin'] extends infer O ? O extends { source: infer S } ? S : never : never; payload?: unknown } }>)
      .map(({ host, ...item }) => (host ? { ...item, origin: { source: host.kind, payload: host.payload } } : item));
  }
  if (data.version !== 2 || !Array.isArray(data.items) || data.items.some(item =>
    !['pending', 'resolved', 'cancelled'].includes(item.state) || !restoredAgentQuestion({ ...item, state: item.state === 'cancelled' ? 'pending' : item.state }))) {
    throw new Error('Agent question state is invalid');
  }
  if (upgrading) { writeRecords(sessionId, data.items); log.info('Agent question records upgraded to version 2', { sessionId, items: data.items.length }); }
  return data.items;
}
function writeRecords(sessionId: string, items: Settlement[]): void {
  const target = file(sessionId);
  mkdirSync(join(target, '..'), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: 2, items })}\n`, { mode: 0o600 });
    renameSync(temporary, target);
    for (const listener of changes) listener();
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* The original write error remains authoritative. */ }
    throw error;
  }
}

export function allAgentQuestionRecords(): Array<{ sessionId: string; item: Settlement }> {
  let names: string[];
  try { names = readdirSync(homePath(resolveGuguHome(), 'agent-questions')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return names.filter(name => /^[a-zA-Z0-9_-]{1,128}\.json$/.test(name)).flatMap(name => {
    const sessionId = name.slice(0,-5);
    return readAgentQuestionRecords(sessionId).map(item => ({ sessionId,item }));
  });
}

/** How a settled question ended; null while it is asked. */
function questionOutcome(state: Settlement['state'], optionId: string | null): AskOutcome | null {
  if (state === 'pending') return null;
  if (state === 'cancelled') return { state: 'withdrawn' };
  if (optionId === 'discuss') return { state: 'discuss' };
  const answers = parseQuestionAnswers(optionId ? JSON.parse(optionId) : null);
  if (!answers) throw new Error('Settled question answers are unreadable');
  return { state: 'answered', answers };
}

// @@@legacy-shim - see `takeOverQuestionCards`: the unpublished cards still on question records.
export function unpublishedQuestionCards(): AskCardRecord[] {
  return allAgentQuestionRecords().flatMap(({ sessionId, item }) => {
    const card = publicQuestionCard(item.origin?.payload);
    if (!card || card.synced) return [];
    const outcome = questionOutcome(item.state, item.optionId);
    return [{ sessionId, itemId: item.itemId, chatId: card.chatId, messageId: card.messageId, ownerUserId: card.ownerUserId,
      words: true as const, outlivesProcess: true as const,
      ...(outcome ? { result: cardResult(outcome, true) } : {}) }];
  });
}
export function rememberAgentQuestion(sessionId: string, question: PendingRequest | Settlement): void {
  const pending = 'state' in question ? question : { ...question, state: 'pending' as const, optionId: null, resolvedBy: null, resolvedAt: null };
  if (!restoredAgentQuestion(pending)) return; // Old process-bound/invalid cards never become durable approvals.
  const items = readAgentQuestionRecords(sessionId);
  if (items.some(item => item.itemId === pending.itemId)) return;
  writeRecords(sessionId, [...items, pending]);
  activitySignal({ event_id: `question.pending:${pending.itemId}`, kind: 'question.pending',
    session_id: sessionId, object_id: pending.itemId, occurred_at: Date.now() });
}
/** One synchronous atomic commit is the answer's CAS, before its inbox delivery or UI acknowledgement. */
export function settleAgentQuestionRecord(sessionId: string, itemId: string, result: { state: 'resolved' | 'cancelled'; optionId: string | null; by: string | null }): void {
  const items = readAgentQuestionRecords(sessionId);
  const current = items.find(item => item.itemId === itemId);
  if (!current) return; // Legacy non-persistent host cards keep their existing semantics.
  if (current.state === 'cancelled' && result.state === 'cancelled') return;
  if (current.state !== 'pending') throw new Error('This question is already settled');
  writeRecords(sessionId, items.map(item => item.itemId === itemId
    ? { ...item, state: result.state, optionId: result.optionId, resolvedBy: result.by, resolvedAt: Date.now() } : item));
  const outcome = questionOutcome(result.state, result.optionId);
  if (outcome) askEnded(sessionId, itemId, outcome);
  activitySignal({ event_id: `question.${result.state}:${itemId}`, kind: `question.${result.state}`,
    session_id: sessionId, object_id: itemId, occurred_at: Date.now() });
}
