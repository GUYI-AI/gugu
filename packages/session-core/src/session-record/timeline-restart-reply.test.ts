import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource, SessionTimeline, TimelineAfterResult, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline, emptyRecordSource } from './index';
import { createGuguJournalSource } from './sources/gugu-journal';
import { SessionRecordNotFoundError } from './sources/shared';

// After a restart the fold reads the journal as skeletons (ids kept, the agent's words left out) and reads back whole
// only what it draws. The turns that settle in the drain ending that read go to the store read back whole, and readers
// must be told them so: told as the skeleton, a reader holding the whole turn swaps its reply for an empty one.

const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (disposers.length > 0) await disposers.pop()?.(); });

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

const T0 = Date.UTC(2026, 11, 14, 7, 0, 0);

function turn(n: number): TranscriptTurn {
  const id = `S:source:ref-${n}`;
  const startedAt = T0 + n * 60_000;
  return {
    id, referenceId: `source:ref-${n}`, seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 5_000,
    outcome: { kind: 'done', reason: 'end_turn' },
    items: [
      { kind: 'message', id: `${id}:user`, seq: 0, role: 'user', text: `Reply with exactly: R-${n}` },
      { kind: 'message', id: `${id}:message:msg-${n}`, seq: 1, role: 'assistant', text: `R-${n}` },
    ],
  } as TranscriptTurn;
}

const line = (one: TranscriptTurn) => `${JSON.stringify({ id: `${one.id}@${one.startedAt}`, at: one.startedAt, turn: one })}\n`;

/** An agent record the fold does not wait for: a journal line is all of its turn as soon as it is read. */
function unwrittenRecord(): SessionRecordSource {
  return { locator: { harness: 'codex', providerSessionId: 'S', roots: [] }, async start() { throw new SessionRecordNotFoundError('not written', []); }, stop() {} };
}

/** The agent's reply a turn ends with. */
const reply = (one: TranscriptTurn) => { const last = one.items.at(-1); return last?.kind === 'message' ? last.text : undefined; };

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

it('tells readers a turn stored after a restart as written, its reply whole', async () => {
  const root = await mkdtemp(join(tmpdir(), 'restart-reply-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'S.jsonl');
  await writeFile(file, line(turn(1)) + line(turn(2)));
  const locator = { harness: 'gugu' as const, providerSessionId: 'S', roots: [root] };
  const journal = () => createGuguJournalSource(locator, { tailDriver: 'external' });
  const opened = journal();
  // The app starts again: the fold reads the journal from its start, as skeletons.
  const timeline: SessionTimeline = await createSessionTimeline(unwrittenRecord(), {
    sessionId: 'S', newEpoch: () => 'e', journal: opened, journalPrimary: true,
    turnStore: memoryStore(), reopen: () => ({ source: emptyRecordSource({ harness: 'codex', providerSessionId: 'S', roots: [] }), journal: journal() }),
  });
  disposers.push(() => timeline.dispose());
  await settle();

  const shown = await timeline.getSnapshot({ limit: 50 });
  expect(shown.turns.map(reply)).toEqual(['R-1', 'R-2']);
  const batches: TimelineAfterResult[] = [];
  timeline.subscribe(shown.cursor, (result) => batches.push(result));

  // The next turn is journaled: the first change after the restart.
  await appendFile(file, line(turn(3)));
  await opened.catchUp?.();
  await settle();

  const told = batches.flatMap((result) => (result.ok ? result.batch.turns : []));
  const replies = told.flatMap((patch) => patch.items.filter((item) => item.kind === 'message' && item.role === 'assistant')
    .map((item) => [patch.id, item.kind === 'message' ? item.text : '']));
  expect(replies.filter(([, text]) => text === '')).toEqual([]);
  expect((await timeline.getSnapshot({ limit: 50 })).turns.map(reply)).toEqual(['R-1', 'R-2', 'R-3']);
});
