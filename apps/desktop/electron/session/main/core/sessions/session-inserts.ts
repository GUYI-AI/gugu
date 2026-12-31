import { isDeepStrictEqual } from 'node:util';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { drawnWith, InsertPlaces, withoutDeliveries, type HeldInsert } from '@gugu/session-core/session-record/inserts';
import type { TimelineInsert } from '@gugu/session-core/session-record';
import { lifeInserts, waitingMessage, type LifeView } from '@shared/core/sessions/session-life';
import { log } from '@main/lib/logger';
import { onSessionLifeView } from './host-session-feeds';
import { sessionLife } from './session-life';
import { sessionRuntime } from './session-row-readers';

/**
 * Where the messages sent to each session stand among what its agent wrote (session-core `inserts.ts`): decided here,
 * by the host, the moment it holds one, against the turn that runs then (`running-turns.ts` tells it), or when the turn
 * that opens over it does. Every timeline
 * of the session draws from this, and a turn that ends is written to the journal as drawn with it, so the place a
 * message got is the place it has on every later read.
 */
const places = new Map<string, InsertPlaces>();
const running = new Map<string, TranscriptTurn>();
const drawings = new Map<string, { turn: TranscriptTurn; inserts: readonly HeldInsert[]; items: TranscriptTurn['items'] }>();
const listeners = new Set<(sessionId: string) => void>();
/** The messages a later turn ended without showing, said once each (`turnEnded`). */
const unshown = new Set<string>();

function hold(sessionId: string, published?: LifeView): InsertPlaces | null {
  // A terminal session runs no timeline that draws them: held, they would stay for good (no ACP turn ever ends there).
  if (sessionRuntime(sessionId) !== 'acp') return places.get(sessionId) ?? null;
  const view = published ?? sessionLife().read(sessionId);
  // A session whose runtime is gone runs no turn: the one it ran ended with it, though no runtime says so (the host
  // commits its copy when the worker restarts, `commitLeftRunningTurns`). Still running here, it would take the next
  // message into a turn that is over, and that message would be left out of the turn that does take it.
  const ended = view.kind === 'dormant' || view.kind === 'failed' || view.kind === 'archived' ? running.get(sessionId) : undefined;
  if (ended) running.delete(sessionId);
  let one = places.get(sessionId);
  if (!one) places.set(sessionId, one = new InsertPlaces());
  const waiting = view.pending.items.filter(row => waitingMessage(row, view.hold)).map(row => row.messageId);
  if (one.hold(lifeInserts(view), running.get(sessionId) ?? null, waiting)) for (const listener of listeners) listener(sessionId);
  // Ended after the view is held: what the turn took is let go of by it (`InsertPlaces.ended`) once the host has.
  if (ended) turnEnded(sessionId, ended);
  return one;
}

/** The session's inserts now, each where it stands. */
export function sessionInserts(sessionId: string): readonly HeldInsert[] {
  return hold(sessionId)?.list() ?? [];
}

/** Those taken that still stand on their own (`InsertPlaces.lingering`): the session's history may show them by now. */
export function lingeringInserts(sessionId: string): readonly TimelineInsert[] {
  return places.get(sessionId)?.lingering() ?? [];
}

/** The session's history shows these messages: one that lingers is drawn there, not on its own. */
export function insertsHeard(sessionId: string, ids: readonly string[]): void {
  const one = places.get(sessionId);
  if (!one?.heard(ids)) return;
  if (one.list().length === 0) places.delete(sessionId);
  for (const listener of listeners) listener(sessionId);
}

export function onSessionInserts(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The turn a session runs, as far as its runtime streamed it; null when it runs none. */
export function runningTurnIs(sessionId: string, turn: TranscriptTurn | null): void {
  if (!turn || turn.outcome || turn.endedAt !== undefined) {
    running.delete(sessionId);
    return;
  }
  running.set(sessionId, turn);
  // What waited when it opened gets its place now, before anything sent later does.
  if (places.get(sessionId)?.opened(turn)) for (const listener of listeners) listener(sessionId);
}

/** `turn` as the journal keeps it: drawn with the messages that stand in it, without where their delivery stood. */
export function turnAsDrawn(sessionId: string, turn: TranscriptTurn): TranscriptTurn {
  // Life publishes a complete view on every change. Only the first drawing may predate our subscription.
  const inserts = places.get(sessionId)?.list() ?? sessionInserts(sessionId);
  if (!inserts.length) return turn;
  // The commit crosses IPC separately. Only the items are drawn, never reuse the copy's outcome or timestamps.
  const prior = drawings.get(sessionId);
  if (prior?.inserts === inserts && prior.turn.id === turn.id && prior.turn.startedAt === turn.startedAt
    && isDeepStrictEqual(prior.turn.items, turn.items)) return { ...turn, items: prior.items };
  const drawn = withoutDeliveries(drawnWith(turn, inserts,
    (insert) => log.warn('sessionInserts: the item an insert stood after is gone from its turn', { sessionId, turnId: turn.id, insertId: insert.id })));
  if (!turn.outcome && turn.endedAt === undefined) drawings.set(sessionId, { turn, inserts, items: drawn.items });
  return drawn;
}

/**
 * A revision of an older turn must leave the current turn and its placements alone. What `turn` itself took is over
 * whichever turn runs now (`InsertPlaces.ended` goes by identity): a turn committed while a later one runs lets go of
 * its own messages too, or one that stood on its own would be held for good.
 */
export function turnEnded(sessionId: string, turn: TranscriptTurn): void {
  const same = (other: TranscriptTurn) => other.id === turn.id && other.startedAt === turn.startedAt;
  const drawing = drawings.get(sessionId);
  if (drawing && same(drawing.turn)) drawings.delete(sessionId);
  const one = places.get(sessionId);
  const listed = one?.list();
  one?.ended(turn);
  for (const messageId of one?.unshownBy(turn) ?? []) {
    if (unshown.has(`${sessionId}/${messageId}`)) continue;
    unshown.add(`${sessionId}/${messageId}`);
    log.warn('sessionInserts: a turn that started after a taken message ended without it; still drawn on its own',
      { sessionId, messageId, turnId: turn.id });
  }
  const current = running.get(sessionId);
  const ran = !current || same(current);
  if (ran) running.delete(sessionId);
  if (!one || (!ran && one.list() === listed)) return;
  if (one.list().length === 0) places.delete(sessionId);
  for (const listener of listeners) listener(sessionId);
}

const settledListeners = new Set<(sessionId: string, turn: TranscriptTurn) => void>();

/** A turn its runtime committed, as the journal gets it (`turnAsDrawn`): the open timelines draw its ending from now. */
export function turnSettled(sessionId: string, turn: TranscriptTurn): void {
  for (const listener of settledListeners) listener(sessionId, turn);
}

export function onTurnSettled(listener: (sessionId: string, turn: TranscriptTurn) => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** From host start: a message is placed when the host holds it, whether or not anybody reads the session. */
export function watchSessionInserts(): () => void {
  const stop = onSessionLifeView((view) => { hold(view.sessionId, view); });
  return () => { stop(); drawings.clear(); running.clear(); };
}
