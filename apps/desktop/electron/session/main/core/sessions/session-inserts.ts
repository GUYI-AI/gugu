import type { TranscriptTurn } from '@gugu/session-core/acp';
import { drawnWith, InsertPlaces, type HeldInsert } from '@gugu/session-core/session-record/inserts';
import { lifeInserts } from '@shared/core/sessions/session-life';
import { log } from '@main/lib/logger';
import { onSessionLifeView } from './host-session-feeds';
import { sessionLife } from './session-life';
import { isLifeSession } from './session-pending';

/**
 * Where the messages sent to each session stand among what its agent wrote (session-core `inserts.ts`): decided here,
 * by the host, the moment it holds one, against the turn that runs then (`running-turns.ts` tells it). Every timeline
 * of the session draws from this, and a turn that ends is written to the journal as drawn with it, so the place a
 * message got is the place it has on every later read.
 */
const places = new Map<string, InsertPlaces>();
const running = new Map<string, TranscriptTurn>();
const listeners = new Set<(sessionId: string) => void>();
const withdrawals = new Set<(sessionId: string, turnId: string) => void>();

function hold(sessionId: string): InsertPlaces | null {
  if (!isLifeSession(sessionId)) return places.get(sessionId) ?? null;
  let one = places.get(sessionId);
  if (!one) places.set(sessionId, one = new InsertPlaces());
  if (one.hold(lifeInserts(sessionLife().read(sessionId)), running.get(sessionId) ?? null)) for (const listener of listeners) listener(sessionId);
  return one;
}

/** The session's inserts now, each where it stands. */
export function sessionInserts(sessionId: string): HeldInsert[] {
  return hold(sessionId)?.list() ?? [];
}

export function onSessionInserts(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The turn a session runs, as far as its runtime streamed it; null when it runs none. */
export function runningTurnIs(sessionId: string, turn: TranscriptTurn | null): void {
  if (turn && !turn.outcome && turn.endedAt === undefined) running.set(sessionId, turn);
  else running.delete(sessionId);
}

/** The runtime took back the turn it had opened for a prompt its agent refused: it never ended, and no session runs it. */
export function turnWithdrawn(sessionId: string, turnId: string): void {
  if (running.get(sessionId)?.id === turnId) running.delete(sessionId);
  for (const listener of withdrawals) listener(sessionId, turnId);
}

export function onTurnWithdrawn(listener: (sessionId: string, turnId: string) => void): () => void {
  withdrawals.add(listener);
  return () => withdrawals.delete(listener);
}

/** `turn` as it is drawn: with the messages that stand in it. */
export function turnAsDrawn(sessionId: string, turn: TranscriptTurn): TranscriptTurn {
  return drawnWith(turn, sessionInserts(sessionId),
    (insert) => log.warn('sessionInserts: the item an insert stood after is gone from its turn', { sessionId, turnId: turn.id, insertId: insert.id }));
}

/** A turn of the session ended (after it was written as drawn). */
export function turnEnded(sessionId: string, turnId: string): void {
  if (running.get(sessionId)?.id === turnId) running.delete(sessionId);
  const one = places.get(sessionId);
  if (!one) return;
  one.ended();
  if (one.list().length === 0) places.delete(sessionId);
  for (const listener of listeners) listener(sessionId);
}

/** From host start: a message is placed when the host holds it, whether or not anybody reads the session. */
export function watchSessionInserts(): () => void {
  return onSessionLifeView((view) => { hold(view.sessionId); });
}
