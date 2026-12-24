import type { SessionTimeline } from '@gugu/session-core/session-record';
import { log } from '@main/lib/logger';
import { fillJournalTurn, heldTurnKeys, keepHeldTurnsWhole, onTurnHeld, releaseHeldTurn } from './session-journal';
import { onSessionLifeView } from './host-session-feeds';

/** A session's open timeline as the timeline cache lends it (`timeline-entries.ts`, which starts this). */
type Entry = { readonly timeline: SessionTimeline; readonly disposed: boolean };
type Timelines<E extends Entry> = {
  acquire(sessionId: string): Promise<{ ok: true; value: E } | { ok: false; error: { code: string } }>;
  release(entry: E): void;
};

/**
 * @@@journal-fill - What a held turn (`@@@held-turn-copy` in session-journal.ts) becomes once the fold has read its
 * agent's record past it: the references the record turned out not to hold are written again in its line from the
 * copy (`fillJournalTurn`), and a turn stored with all it refers to lets its copy go. The fold alone says which:
 * what the record holds is never asked here. A session holding a turn keeps its timeline open for this, and lets it
 * go once it holds none, or once its runtime ends: then nothing more is read past its turns, which are kept whole
 * (`keepHeldTurnsWhole`). The timeline cache starts it.
 */
export function startJournalFill<E extends Entry>({ acquire, release }: Timelines<E>): () => void {
  const watched = new Map<string, { entry: E; stop: () => void }>();
  const opening = new Set<string>();
  let stopped = false;

  const detach = (sessionId: string) => {
    const one = watched.get(sessionId);
    if (!one) return;
    watched.delete(sessionId);
    one.stop();
    release(one.entry);
  };

  /** Fill what the fold says is missing, let go of copies whose turns it stored (or no longer has), and stop when none is left. */
  const settle = async (sessionId: string, change: { missing?: readonly { line: string; refs: readonly string[] }[]; stored?: readonly string[] }) => {
    const one = watched.get(sessionId);
    if (!one) return;
    if (one.entry.disposed) { watched.delete(sessionId); one.stop(); return; }
    for (const { line, refs } of change.missing ?? []) await fillJournalTurn(sessionId, line, refs);
    for (const line of change.stored ?? []) await releaseHeldTurn(sessionId, line);
    const left = await heldTurnKeys(sessionId);
    if (left.length === 0) detach(sessionId);
  };

  const attach = async (sessionId: string) => {
    if (stopped || watched.has(sessionId) || opening.has(sessionId)) return;
    opening.add(sessionId);
    try {
      const result = await acquire(sessionId);
      if (!result.ok) {
        log.warn('journalFill: the session\'s timeline did not open; its held turns wait for the next open', { sessionId, code: result.error.code });
        return;
      }
      const entry = result.value;
      const timeline = entry.timeline;
      if (stopped || !timeline.watchJournal || !timeline.journalMissing || !timeline.journalHolds) { release(entry); return; }
      const stop = timeline.watchJournal((change) => {
        void settle(sessionId, change).catch((error: unknown) => log.error('journalFill: a held turn was not settled', { sessionId, error: String(error) }));
      });
      watched.set(sessionId, { entry, stop });
      // What the fold read before this listened: what it holds as missing now, and copies of turns it no longer holds
      // (stored already, or reverted out, by a host that ended before letting them go). A copy is written after its line,
      // so the fold, read up to now, has read the line of every copy here: one it does not hold is not one unread.
      const held = await heldTurnKeys(sessionId);
      await timeline.catchUp();
      const missing = timeline.journalMissing();
      const told = new Set(missing.map(({ line }) => line));
      const stored = held.filter((line) => !told.has(line) && !timeline.journalHolds!(line));
      await settle(sessionId, { missing, stored });
    } finally {
      opening.delete(sessionId);
    }
  };

  const holding = new Set<string>();
  const watch = (sessionId: string) => {
    holding.add(sessionId);
    void attach(sessionId).catch((error: unknown) => log.error('journalFill: a session holding turns was not watched', { sessionId, error: String(error) }));
  };
  const stopHeld = onTurnHeld(watch);
  const stopLife = onSessionLifeView(({ sessionId, kind }) => {
    if (!holding.has(sessionId) || kind === 'starting' || kind === 'ready') return;
    holding.delete(sessionId);
    detach(sessionId);
    void keepHeldTurnsWhole(sessionId).catch((error: unknown) => log.error('journalFill: the held turns of an ended runtime were not kept', { sessionId, error: String(error) }));
  });
  return () => {
    stopped = true;
    stopHeld();
    stopLife();
    for (const sessionId of [...watched.keys()]) detach(sessionId);
  };
}
