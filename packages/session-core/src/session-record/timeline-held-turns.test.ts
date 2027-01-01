import { afterEach, describe, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { RecordEntry, SessionRecordSource, SessionTimeline } from './index';
import type { TimelineAfterResult } from './contract';
import { memoryTurnStore } from './test-support';
import { createFeedTimeline, createSessionTimeline, emptyRecordSource, TurnFold } from './index';
import { SessionRecordNotFoundError } from './sources/shared';
import { decodeJournalTurn, shellOf } from './journal-v2';

// A turn the runtime let go of is drawn until the fold has its journal line. When nothing else is awaited for that turn
// (its record already has it), the fold stores it in the same read that brought the line, so the line never stands in
// the tail: the held turn has to go when its turn is stored, or it is drawn twice and the chat view loses the reply
// before it.

const disposers: Array<() => void> = [];
afterEach(() => { while (disposers.length > 0) disposers.pop()?.(); });

const memoryStore = memoryTurnStore;

/** Gugu's journal, fed by the test as the host appends to it. */
function fedJournal(): SessionRecordSource & { append(turn: TranscriptTurn): void } {
  let take: ((entries: RecordEntry[]) => void) | null = null;
  const lines: RecordEntry[] = [];
  return {
    locator: { harness: 'gugu', providerSessionId: 'S', roots: [] },
    async start(events) { take = events.onEntries; if (lines.length) take(lines); },
    stop() {},
    append(turn) {
      const entry = { key: `gugu:${turn.id}@${turn.startedAt ?? 0}`, at: turn.startedAt ?? 0, committed: turn } as RecordEntry;
      lines.push(entry);
      take?.([entry]);
    },
  };
}

const T0 = Date.UTC(2026, 11, 14, 7, 0, 0);

function turn(n: number, ended: boolean): TranscriptTurn {
  const id = `S:source:ref-${n}`;
  const startedAt = T0 + n * 60_000;
  return {
    id, referenceId: `source:ref-${n}`, seq: 0, initiator: 'user', startedAt,
    ...(ended ? { endedAt: startedAt + 5_000, outcome: { kind: 'done', reason: 'end_turn' } } : {}),
    items: [
      { kind: 'message', id: `${id}:user`, seq: 0, role: 'user', text: `Reply with exactly: R-${n}` },
      { kind: 'message', id: `${id}:message:msg-${n}`, seq: 1, role: 'assistant', text: `R-${n}` },
    ],
  } as TranscriptTurn;
}

/** An agent's record, fed by the test as the agent writes it. */
function fedRecord(): SessionRecordSource & { append(entry: RecordEntry): void } {
  let take: ((entries: RecordEntry[]) => void) | null = null;
  const lines: RecordEntry[] = [];
  return {
    locator: { harness: 'codex', providerSessionId: 'S', roots: [] },
    async start(events) { take = events.onEntries; if (lines.length) take(lines); },
    stop() {},
    append(entry) { lines.push(entry); take?.([entry]); },
  };
}

/** An agent record the fold does not wait for: a journal line is all of its turn as soon as it is read. */
function unwrittenRecord(): SessionRecordSource {
  return { locator: { harness: 'codex', providerSessionId: 'S', roots: [] }, async start() { throw new SessionRecordNotFoundError('not written', []); }, stop() {} };
}

async function open(journal: ReturnType<typeof fedJournal>): Promise<SessionTimeline> {
  const timeline = await createSessionTimeline(unwrittenRecord(), {
    sessionId: 'S', newEpoch: () => 'e', journal, journalPrimary: true,
    turnStore: memoryStore(), reopen: () => ({ source: emptyRecordSource({ harness: 'codex', providerSessionId: 'S', roots: [] }), journal }),
  });
  disposers.push(() => timeline.dispose());
  return timeline;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

it('draws a turn the runtime let go of once, after the fold stored its journal line', async () => {
  const journal = fedJournal();
  journal.append(turn(1, true));
  const timeline = await open(journal);
  await settle();

  // The restarted runtime runs turn 2, lets go of it, and the host journals it.
  timeline.syncActiveTurn(turn(2, false));
  timeline.syncActiveTurn(null);
  journal.append(turn(2, true));
  await timeline.catchUp?.();
  await settle();

  const shown = (await timeline.getSnapshot({ limit: 50 })).turns;
  expect(shown.map((one) => [one.id, one.seq, one.outcome?.kind])).toEqual([
    ['S:source:ref-1', 0, 'done'],
    ['S:source:ref-2', 1, 'done'],
  ]);
});

it('draws a turn once when the fold stored its journal line before the runtime let go of it', async () => {
  const journal = fedJournal();
  journal.append(turn(1, true));
  const timeline = await open(journal);
  await settle();

  timeline.syncActiveTurn(turn(2, false));
  journal.append(turn(2, true));
  await timeline.catchUp?.();
  await settle();
  timeline.syncActiveTurn(null);
  await settle();

  const shown = (await timeline.getSnapshot({ limit: 50 })).turns;
  expect(shown.map((one) => [one.id, one.seq, one.outcome?.kind])).toEqual([
    ['S:source:ref-1', 0, 'done'],
    ['S:source:ref-2', 1, 'done'],
  ]);
});

// A stopped turn's record can end it before it holds the agent's message: the journal line refers to words the record
// lacks, the fold settles it (the record ended the turn too) and draws that line as "not here" until the host writes it
// again with what the runtime drew (`@@@journal-fill`). The runtime's copy stays drawn until then, or the reply is
// swapped for that line and back.
describe('a turn the runtime let go of whose journal line the record does not hold yet', () => {
  const stopped = (n: number): TranscriptTurn => ({ ...turn(n, true), outcome: { kind: 'cancelled' } } as TranscriptTurn);
  /** Turn `n`'s line as the host writes it: the agent's message a reference into the record (`final`: nothing will fill it). */
  const referring = (n: number, final = false): TranscriptTurn => {
    const drawn = stopped(n);
    const [asked, said] = drawn.items;
    const items = [{ o: asked }, { r: `message:msg-${n}`, t: 'text', len: (said as { text: string }).text.length, ...(final ? { final: true } : {}), s: shellOf(said!) }];
    return decodeJournalTurn({ ...drawn, items })!;
  };
  /** The agent's record of a stopped turn, as it writes it on a stop: the person's message, then the stop, not the reply. */
  const recorded = (n: number): RecordEntry[] => {
    const at = stopped(n).startedAt!;
    return [{ key: `rec-${n}:user`, at, turn: `rec-${n}`, event: { kind: 'message', messageId: `u-${n}`, role: 'user', text: `Reply with exactly: R-${n}` } },
      { key: `rec-${n}:end`, at: at + 5_000, boundary: { kind: 'turn_aborted' } }] as RecordEntry[];
  };
  const shown = async (timeline: SessionTimeline) => (await timeline.getSnapshot({ limit: 50 })).turns.map((one) => [one.id,
    one.items.map((item) => item.kind === 'message' ? item.text : item.kind === 'session-notice' ? `[${item.code}]` : item.kind)]);

  async function stoppedTurn(final: boolean, record = fedRecord(), written: RecordEntry[] = recorded(2)) {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await createSessionTimeline(record, {
      sessionId: 'S', newEpoch: () => 'e', journal, journalPrimary: true,
      turnStore: memoryStore(), reopen: () => ({ source: emptyRecordSource({ harness: 'codex', providerSessionId: 'S', roots: [] }), journal }),
    });
    disposers.push(() => timeline.dispose());
    await settle();
    timeline.syncActiveTurn(turn(2, false));
    timeline.syncActiveTurn(null);
    for (const entry of written) record.append(entry);
    journal.append(referring(2, final));
    await timeline.catchUp?.();
    await settle();
    return { timeline, journal, record };
  }

  it('draws the runtime\'s reply until the line is filled, then the line, never the "not here" line in between', async () => {
    const { timeline, journal } = await stoppedTurn(false);
    expect(timeline.journalMissing?.()).toEqual([{ line: `S:source:ref-2@${T0 + 2 * 60_000}`, refs: ['message:msg-2/text'] }]);
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', 'R-2']],
    ]);
    // The fill: the line written again with what was drawn. The journal draws it now, once.
    journal.append(stopped(2));
    await timeline.catchUp?.();
    await settle();
    expect(timeline.journalMissing?.()).toEqual([]);
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', 'R-2']],
    ]);
  });

  it('lets the copy go when the line says nothing will fill its reference, and draws the "not here" line', async () => {
    const { timeline } = await stoppedTurn(true);
    expect(timeline.journalMissing?.()).toEqual([]);
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', '[transcript-entry-missing]']],
    ]);
  });
  it('draws the runtime\'s reply while the record has not caught up with the turn, then the record\'s, never the turn without it', async () => {
    // The record is late: it holds the person's message, not the reply, and has not ended the turn.
    const [asked] = recorded(2);
    const { timeline, record } = await stoppedTurn(false, fedRecord(), [asked!]);
    expect(timeline.journalMissing?.()).toEqual([]);
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', 'R-2']],
    ]);
    // The record catches up: the reply, then the stop. The line is drawn whole from it now, once.
    record.append({ key: 'rec-2:said', at: T0 + 2 * 60_000 + 1_000, event: { kind: 'message', messageId: 'msg-2', role: 'assistant', text: 'R-2' } } as RecordEntry);
    record.append(recorded(2)[1]!);
    await timeline.catchUp?.();
    await settle();
    expect(timeline.journalMissing?.()).toEqual([]);
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', 'R-2']],
    ]);
  });
  it('draws the copy in its line\'s place when the next turn comes before the line is whole', async () => {
    const { timeline, journal } = await stoppedTurn(false);
    // The person sends again: turn 3 runs, ends and is journaled whole while turn 2's line still lacks its reply.
    timeline.syncActiveTurn(turn(3, false));
    await settle();
    expect((await shown(timeline)).map(([id]) => id)).toEqual(['S:source:ref-1', 'S:source:ref-2', 'S:source:ref-3']);
    timeline.syncActiveTurn(null);
    journal.append(turn(3, true));
    await timeline.catchUp?.();
    await settle();
    expect(await shown(timeline)).toEqual([
      ['S:source:ref-1', ['Reply with exactly: R-1', 'R-1']],
      ['S:source:ref-2', ['Reply with exactly: R-2', 'R-2']],
      ['S:source:ref-3', ['Reply with exactly: R-3', 'R-3']],
    ]);
  });
});

// Stopped before a word, the runtime's last frame of the turn holds only the person's message and no ending: drawn so
// until the journal line came, the turn's process row went and the stop line came ~50 ms later. The runtime's settled
// turn (its commit) is drawn from the moment the runtime lets go, whichever of the two comes first.
describe('a turn the runtime settles as it lets go of it', () => {
  const asked = (n: number): TranscriptTurn => ({ ...turn(n, false), items: [turn(n, false).items[0]!] } as TranscriptTurn);
  const settledAs = (n: number, kind: 'cancelled' | 'done'): TranscriptTurn =>
    ({ ...asked(n), endedAt: asked(n).startedAt! + 1_500, outcome: kind === 'done' ? { kind, reason: 'end_turn' } : { kind } } as TranscriptTurn);
  const last = async (timeline: SessionTimeline) => (await timeline.getSnapshot({ limit: 50 })).turns.at(-1)!;

  it.each([['its commit first', true], ['its running turn going first', false]])('draws the stop from the first frame, %s', async (_name, commitFirst) => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    await settle();
    timeline.syncActiveTurn(asked(2));
    if (commitFirst) timeline.syncSettledTurn(settledAs(2, 'cancelled'));
    timeline.syncActiveTurn(null);
    if (!commitFirst) timeline.syncSettledTurn(settledAs(2, 'cancelled'));
    expect(await last(timeline)).toMatchObject({ id: 'S:source:ref-2', outcome: { kind: 'cancelled' } });
    // The journal line is the same turn: drawn once, the same ending.
    journal.append(settledAs(2, 'cancelled'));
    await timeline.catchUp?.();
    await settle();
    const shown = (await timeline.getSnapshot({ limit: 50 })).turns;
    expect(shown.map((one) => [one.id, one.outcome?.kind])).toEqual([['S:source:ref-1', 'done'], ['S:source:ref-2', 'cancelled']]);
  });

  it('draws the ending the runtime settled when the turn ended as the stop came: never a stop of its own', async () => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    await settle();
    timeline.syncActiveTurn(asked(2));
    timeline.syncActiveTurn(null);
    timeline.syncSettledTurn(settledAs(2, 'done'));
    expect((await last(timeline)).outcome?.kind).toBe('done');
  });

  // The journal line is what the transcript keeps: when it says otherwise (the run ended or failed as the stop came,
  // and the record has it so), its ending replaces the held one in the same row, never beside it.
  it.each([['done'], ['error']] as const)('gives way to the journal line when it says %s', async (kind) => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    await settle();
    timeline.syncActiveTurn(asked(2));
    timeline.syncActiveTurn(null);
    timeline.syncSettledTurn(settledAs(2, 'cancelled'));
    expect(await last(timeline)).toMatchObject({ id: 'S:source:ref-2', outcome: { kind: 'cancelled' } });
    const outcome = kind === 'done' ? { kind, reason: 'end_turn' } : { kind, reason: 'process_closed' };
    journal.append({ ...settledAs(2, 'cancelled'), outcome } as TranscriptTurn);
    await timeline.catchUp?.();
    await settle();
    const shown = (await timeline.getSnapshot({ limit: 50 })).turns;
    expect(shown.map((one) => [one.id, one.outcome?.kind])).toEqual([['S:source:ref-1', 'done'], ['S:source:ref-2', kind]]);
  });

  it('leaves a settled turn of another run alone', async () => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    await settle();
    timeline.syncActiveTurn(asked(2));
    timeline.syncSettledTurn({ ...settledAs(2, 'cancelled'), startedAt: asked(2).startedAt! - 1 } as TranscriptTurn);
    timeline.syncActiveTurn(null);
    expect((await last(timeline)).outcome).toBeUndefined();
  });
});

describe('a journal turn arriving before waiting inputs', () => {
  const waiting = (count: number, suffix = '') => Array.from({ length: count }, (_, i) => ({
    place: null,
    insert: { id: `input-${i}${suffix}`, text: 'waiting', sentAt: T0 + 300_000 + i, delivery: { state: 'receiving' as const } },
  }));

  it('sends the new turn and the moves to both subscribers and readers catching up', async () => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    timeline.syncInserts(waiting(20));
    await settle();
    const cursor = timeline.getCursor();
    const added = turn(2, true);
    journal.append(added);
    await timeline.catchUp?.();
    await settle();
    // Both readers resume at the cursor from before the journal append.
    const pushed = new Promise<TimelineAfterResult>(resolve => {
      disposers.push(timeline.subscribe(cursor, resolve));
    });
    const whole = new Promise<TimelineAfterResult>(resolve => {
      disposers.push(timeline.subscribe(cursor, resolve, { wholeTurns: true }));
    });
    expect(await whole).toMatchObject({ ok: false, reset: 'gap_too_large' });
    for (const result of [await pushed, await timeline.getAfter(cursor)]) {
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reset);
      expect(result.batch.turns[0]?.id).toBe(added.id);
      expect(result.batch.turns.slice(1).map(patch => patch.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
      expect(result.batch.turns.slice(1).flatMap(patch => patch.items)).toEqual([]);
    }
  });

  it('still resets for more than a page of new inputs', async () => {
    const timeline = await open(fedJournal());
    const cursor = timeline.getCursor();
    timeline.syncInserts(waiting(21));
    expect(await timeline.getAfter(cursor)).toMatchObject({ ok: false, reset: 'gap_too_large' });
  });

  it('still resets when the position patches would exceed the page budget', async () => {
    const journal = fedJournal();
    journal.append(turn(1, true));
    const timeline = await open(journal);
    timeline.syncInserts(waiting(20, 'x'.repeat(4096)));
    await settle();
    const cursor = timeline.getCursor();
    journal.append(turn(2, true));
    await timeline.catchUp?.();
    await settle();
    expect(await timeline.getAfter(cursor)).toMatchObject({ ok: false, reset: 'gap_too_large' });
  });
});

it('reads the page at one store boundary when a live turn moves into the segment being read', async () => {
  const journal = fedJournal();
  for (let i = 1; i <= 4; i++) journal.append(turn(i, true));
  const feed = new TurnFold(unwrittenRecord(), {
    sessionId: 'S', journal, journalPrimary: true, turnStore: memoryStore(),
    reopen: () => ({ source: unwrittenRecord(), journal }),
  });
  await feed.begin();
  const timeline = createFeedTimeline(feed, { sessionId: 'S' });
  disposers.push(() => timeline.dispose());
  timeline.syncInserts([{ place: null, insert: { id: 'waiting', text: 'waiting', sentAt: T0 + 600_000, delivery: { state: 'receiving' } } }]);
  const first = await timeline.getSnapshot({ limit: 1 });
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const turns = feed.turns.bind(feed);
  feed.turns = async (from, to) => {
    reading.resolve();
    await resume.promise;
    return turns(from, to);
  };
  const page = timeline.getOlder({ beforeTurnId: first.turns[0]!.id, limit: 4 });
  await reading.promise;
  journal.append(turn(5, true));
  await feed.catchUp();
  resume.resolve();
  const older = await page;
  expect(older.turns.map(row => row.id)).toEqual([2, 3, 4, 5].map(i => turn(i, true).id));
  expect(older.hasOlder).toBe(true);
});
