import { afterEach, expect, it, vi } from 'vitest';
import type { JournalFoldChange } from '@gugu/session-core/session-record';

const mocks = vi.hoisted(() => ({
  held: new Map<string, string[]>(), filled: [] as unknown[], released: [] as unknown[], listener: null as ((sessionId: string) => void) | null,
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./session-journal', () => ({
  onTurnHeld: (listener: (sessionId: string) => void) => { mocks.listener = listener; return () => { mocks.listener = null; }; },
  heldTurnKeys: async (sessionId: string) => mocks.held.get(sessionId) ?? [],
  fillJournalTurn: async (sessionId: string, line: string, refs: string[]) => {
    mocks.filled.push([sessionId, line, refs]);
    mocks.held.set(sessionId, (mocks.held.get(sessionId) ?? []).filter((one) => one !== line));
  },
  releaseHeldTurn: async (sessionId: string, line: string) => {
    mocks.released.push([sessionId, line]);
    mocks.held.set(sessionId, (mocks.held.get(sessionId) ?? []).filter((one) => one !== line));
  },
}));
const { startJournalFill } = await import('./journal-fill');

afterEach(() => { mocks.held.clear(); mocks.filled = []; mocks.released = []; });

/** A timeline the fold of which holds `tail` lines, `missing` among them; its listener as the fold would call it. */
function timeline(tail: string[], missing: { line: string; refs: string[] }[], unread: string[] = []) {
  let listener: ((change: JournalFoldChange) => void) | null = null;
  return {
    tell: (change: JournalFoldChange) => listener?.(change),
    listening: () => listener !== null,
    entry: { disposed: false, timeline: {
      watchJournal: (fn: (change: JournalFoldChange) => void) => { listener = fn; return () => { listener = null; }; },
      journalMissing: () => missing,
      journalHolds: (line: string) => tail.includes(line),
      catchUp: async () => { tail.push(...unread.splice(0)); },
    } as never },
  };
}

// @@@journal-fill: a session holding turns opens its timeline; what the fold read before it listened is settled at
// once (missing → filled, no longer held by the fold → let go), later word from the fold as it comes, and the timeline
// is let go once nothing is held.
it('settles held turns as the fold says, and lets the timeline go once none is held', async () => {
  mocks.held.set('S', ['t1@1', 't2@2', 't3@3', 't4@4']);
  const fold = timeline(['t2@2', 't3@3', 't4@4'], [{ line: 't2@2', refs: ['tool:c1'] }]);
  const release = vi.fn();
  const stop = startJournalFill({ acquire: async () => ({ ok: true as const, value: fold.entry }), release });
  mocks.listener!('S');
  await vi.waitFor(() => expect(mocks.filled).toEqual([['S', 't2@2', ['tool:c1']]]));
  expect(mocks.released).toEqual([['S', 't1@1']]);
  expect(fold.listening()).toBe(true);
  fold.tell({ missing: [{ line: 't3@3', refs: ['message:m/text'] }], stored: ['t4@4'] });
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  expect(mocks.filled).toEqual([['S', 't2@2', ['tool:c1']], ['S', 't3@3', ['message:m/text']]]);
  expect(mocks.released).toEqual([['S', 't1@1'], ['S', 't4@4']]);
  expect(fold.listening()).toBe(false);
  stop();
});

// A turn is held as soon as its line is written, often before the fold has read that line: not holding it yet is not
// having stored it, and the copy is what fills the line should the record turn out to lack some of it.
it('keeps the copy of a turn whose line the fold has not read yet', async () => {
  mocks.held.set('S', ['t1@1']);
  const fold = timeline([], [], ['t1@1']);
  const release = vi.fn();
  const stop = startJournalFill({ acquire: async () => ({ ok: true as const, value: fold.entry }), release });
  mocks.listener!('S');
  await vi.waitFor(() => expect(fold.listening()).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mocks.released).toEqual([]);
  fold.tell({ missing: [{ line: 't1@1', refs: ['tool:c1'] }] });
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  expect(mocks.filled).toEqual([['S', 't1@1', ['tool:c1']]]);
  stop();
});
