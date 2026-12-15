import { afterEach, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { RecordEntry, SessionRecordSource, SessionTimeline, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline, emptyRecordSource } from './index';
import { SessionRecordNotFoundError } from './sources/shared';

// A turn the runtime let go of is drawn until the fold has its journal line. When nothing else is awaited for that turn
// (its record already has it), the fold stores it in the same read that brought the line, so the line never stands in
// the tail: the held turn has to go when its turn is stored, or it is drawn twice and the chat view loses the reply
// before it.

const disposers: Array<() => void> = [];
afterEach(() => { while (disposers.length > 0) disposers.pop()?.(); });

function memoryStore(): TimelineTurnStore {
  const segments = new Map<string, string>();
  return {
    async write(generation, segment, data) { segments.set(`${generation}/${segment}`, JSON.stringify(data)); },
    async read(generation, segment) {
      const data = segments.get(`${generation}/${segment}`);
      if (data === undefined) throw new Error(`no segment ${generation}/${segment}`);
      return JSON.parse(data) as TimelineSegment;
    },
  };
}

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
