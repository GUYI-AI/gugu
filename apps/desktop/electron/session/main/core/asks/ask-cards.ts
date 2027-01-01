/**
 * @@@ask-cards - An Ask raised while an agent works on a group's message also shows in that group, as one card.
 * Every Ask goes through here when it starts and when it ends, whether the host asked it or the runtime did: the host
 * posts the card (`setAskCardPoster`), and what is kept here is the outbox its result is published from
 * (`sessionpage/question-card-sync.ts`), so a restart or a failed RPC cannot lose it.
 *
 * What a card may say: the words of an Ask only when the agent named the message it asks from (`sourceLink`), since it
 * wrote them for that chat. Every other card carries no title, command, path or option text, and its result says
 * only how it ended.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SettlementOption, SettlementQuestion, QuestionAnswer } from '@gugu/session-core/session-record/contract';
import type { QuestionCardResult } from '@gugu/core/shared/ui/agentCardModels';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { homePath } from '@gugu/core/local/state/localData';
import { log } from '@main/lib/logger';

export type AskStarted = {
  sessionId: string;
  projectId: string;
  itemId: string;
  questions?: readonly SettlementQuestion[];
  sourceLink?: string;
  /** Still asked after the host restarts. */
  outlivesProcess?: true;
};
export type AskCardDestination = { chatId: string; messageId: string; ownerUserId: string };
export type AskCardRecord = AskCardDestination & {
  sessionId: string;
  itemId: string;
  /** The card shows the question's own words, so its result may carry the answers. */
  words?: true;
  outlivesProcess?: true;
  result?: QuestionCardResult;
  synced?: true;
};
/** `remember` commits the card before its network write; false: the Ask has ended meanwhile, post nothing. */
export type AskCardPoster = (ask: AskStarted, remember: (card: AskCardDestination) => boolean) => Promise<void>;
export type AskOutcome =
  | { state: 'allowed' | 'rejected' | 'withdrawn' | 'discuss' }
  | { state: 'answered'; answers: readonly QuestionAnswer[] };

/** Published records kept, so an Ask reported again after its card was settled does not get a second card. */
const KEPT_SYNCED = 200;

const key = (sessionId: string, itemId: string) => JSON.stringify([sessionId, itemId]);
const changes = new Set<() => void>();
/** Asks started by this process whose card is not committed yet, with how they ended if they already did. */
const posting = new Map<string, { outcome?: AskOutcome }>();
/** What this process started: everything else in the file is from an earlier one. */
const startedHere = new Set<string>();
const decisions = new Map<string, AskOutcome>();
/** Asks that start before the host can post wait for it here. */
const first = Promise.withResolvers<AskCardPoster>();
let poster = first.promise;

export function setAskCardPoster(next: AskCardPoster): void {
  first.resolve(next);
  poster = Promise.resolve(next);
}

export function onAskCardsChanged(listener: () => void): () => void {
  changes.add(listener);
  return () => { changes.delete(listener); };
}

function file(): string {
  return homePath(resolveGuguHome(), 'ask-cards.json');
}

export function allAskCards(): AskCardRecord[] {
  let text: string;
  try { text = readFileSync(file(), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const data = JSON.parse(text) as { version: number; items: AskCardRecord[] };
  if (data.version !== 1 || !Array.isArray(data.items)) throw new Error('Ask card state is invalid');
  return data.items;
}

function write(items: AskCardRecord[]): void {
  const target = file();
  const dropped = new Set(items.filter(item => item.synced).slice(0, -KEPT_SYNCED));
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: 1, items: items.filter(item => !dropped.has(item)) })}\n`, { mode: 0o600 });
    renameSync(temporary, target);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* The original write error remains authoritative. */ }
    throw error;
  }
  for (const listener of changes) listener();
}

const same = (sessionId: string, itemId: string) => (card: AskCardRecord) => card.sessionId === sessionId && card.itemId === itemId;

/** The result a card publishes: without the question's words, only how it ended. */
export function cardResult(outcome: AskOutcome, words: boolean): QuestionCardResult {
  if (outcome.state === 'allowed' || outcome.state === 'rejected') return { state: 'answered', answers: [{ selected: [outcome.state] }] };
  if (outcome.state === 'answered') return { state: 'answered', answers: words ? [...outcome.answers] : [{ selected: ['answered'] }] };
  return { state: outcome.state };
}

/** What picking this option decides; an option that neither allows nor rejects just ends the Ask. */
export function optionOutcome(options: readonly SettlementOption[] | undefined, optionId: string): AskOutcome {
  const kind = options?.find(option => option.optionId === optionId)?.kind;
  if (kind?.startsWith('allow')) return { state: 'allowed' };
  return { state: kind?.startsWith('reject') ? 'rejected' : 'withdrawn' };
}

/** Never throws: the Ask is asked in its session whether or not its group gets a card. Repeats are ignored. */
export function askStarted(ask: AskStarted): void {
  const id = key(ask.sessionId, ask.itemId);
  try {
    startedHere.add(id);
    if (posting.has(id) || allAskCards().some(same(ask.sessionId, ask.itemId))) return;
  } catch (error) {
    log.error('askCards: the cards could not be read', { sessionId: ask.sessionId, error: String(error) });
    return;
  }
  const state: { outcome?: AskOutcome } = {};
  posting.set(id, state);
  const words = Boolean(ask.sourceLink && ask.questions?.length);
  void poster.then(post => post(ask, destination => {
    if (state.outcome) return false;
    write([...allAskCards(), { ...destination, sessionId: ask.sessionId, itemId: ask.itemId,
      ...(words ? { words: true as const } : {}), ...(ask.outlivesProcess ? { outlivesProcess: true as const } : {}) }]);
    return true;
  })).catch((error: unknown) => log.warn('askCards: the group card was not posted', { sessionId: ask.sessionId, itemId: ask.itemId, error: String(error) }))
    .finally(() => { posting.delete(id); });
}

/** The answer a runtime request is about to be given, so its end says so; undefined takes it back. */
export function noteAskDecision(sessionId: string, itemId: string, outcome: AskOutcome | undefined): void {
  if (outcome) decisions.set(key(sessionId, itemId), outcome);
  else decisions.delete(key(sessionId, itemId));
}

/** The first end wins. Without an outcome: the noted decision, else the Ask was withdrawn. */
export function askEnded(sessionId: string, itemId: string, given?: AskOutcome): void {
  const id = key(sessionId, itemId);
  const outcome = given ?? decisions.get(id) ?? { state: 'withdrawn' };
  decisions.delete(id);
  const pending = posting.get(id);
  if (pending) pending.outcome ??= outcome;
  try {
    const items = allAskCards();
    const card = items.find(same(sessionId, itemId));
    if (!card || card.result) return;
    write(items.map(item => item === card ? { ...item, result: cardResult(outcome, item.words === true) } : item));
  } catch (error) {
    log.error('askCards: the end of an Ask was not recorded', { sessionId, itemId, error: String(error) });
  }
}

export function markAskCardSynced(sessionId: string, itemId: string): void {
  write(allAskCards().map(card => same(sessionId, itemId)(card) ? { ...card, synced: true } : card));
}

/** Nobody waits on an Ask an earlier process held, unless it outlives its process: its card is over. */
export function endProcessBoundAskCards(): void {
  for (const card of allAskCards()) {
    if (!card.result && !card.outlivesProcess && !startedHere.has(key(card.sessionId, card.itemId))) askEnded(card.sessionId, card.itemId);
  }
}

// @@@legacy-shim - question cards posted before this file were kept on their question's record (`publicCard`). Those not
// published yet are taken over once. Expires when no host upgraded from 2027-01 or earlier still holds an open card.
export function takeOverQuestionCards(cards: readonly AskCardRecord[]): void {
  const items = allAskCards();
  const fresh = cards.filter(card => !items.some(same(card.sessionId, card.itemId)));
  if (fresh.length) write([...items, ...fresh]);
}
