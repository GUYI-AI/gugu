/**
 * Render-verify, state layer (no DOM): the product timeline (createSessionTimeline) reading a record while it is written
 * shows what the same record read whole shows. fast-check's scheduler picks where tail reads cut the record and when the
 * host's queue changes between them; a failure prints the schedule, shrunk, with the seed that replays it.
 *
 * Every published snapshot:
 *   R1 — no item id twice.
 *   R2 — the person's messages the record holds keep the record's order.
 * Once the record is read to its end and the queue is empty:
 *   live ≡ cold — the snapshot equals the record read whole (publish counters aside).
 *
 * live ≡ cold needs no hand-written expectation, and cannot see a reader that misreads a line: both sides read with it.
 * That is what the raw-line expectation of the browser stage (fold.test.ts `rawTyped`) is for.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createSessionTimeline } from '../../src/session-record/timeline';
import type { TranscriptTurn } from '../../src/acp/models/turns';
import { decodeRecord, FIXTURES, handFedSource, type Harness, RECORDS, runSettings, timelineOptions } from './record-ops';

type Item = TranscriptTurn['items'][number];
function items(turns: readonly TranscriptTurn[]): Item[] {
  const out: Item[] = [];
  const visit = (list: readonly Item[]) => {
    for (const item of list) { out.push(item); const children = (item as { children?: Item[] }).children; if (children?.length) visit(children); }
  };
  for (const turn of turns) visit(turn.items);
  return out;
}
const userTexts = (turns: readonly TranscriptTurn[]) =>
  items(turns).flatMap((item) => (item.kind === 'message' && item.role === 'user' ? [item.text] : []));

function stateRules(turns: readonly TranscriptTurn[], recordOrder: readonly string[]): void {
  const ids = items(turns).map((item) => item.id);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (twice.length) throw new Error(`R1: item id twice: ${twice.slice(0, 3).join(', ')}`);
  let at = -1;
  for (const text of userTexts(turns)) {
    if (!recordOrder.includes(text)) continue; // only queued so far
    const next = recordOrder.indexOf(text, at + 1);
    if (next < 0) throw new Error(`R2: "${text.slice(0, 48)}" drawn out of the record's order`);
    at = next;
  }
}

/** What a reader can see differ: everything but the publish counters. */
const comparable = (turns: readonly TranscriptTurn[]) => JSON.parse(JSON.stringify(turns, (key, value) => (key === 'seq' ? undefined : value)));

const CORPUS: [Harness, string][] = [
  ['claude', join(FIXTURES, 'claude-session.jsonl')],
  ['claude', join(FIXTURES, 'claude-steered-session.jsonl')],
  ['claude', join(FIXTURES, 'claude-rewound-session.jsonl')],
  ['claude', join(FIXTURES, 'claude-revert-resend.jsonl')],
  ['claude', join(FIXTURES, 'claude-revert-noresend.jsonl')],
  ['claude', join(FIXTURES, 'claude-final-fragments.jsonl')],
  ['claude', join(RECORDS, 'claude-fancy-crowd.jsonl')],
  ['claude', join(RECORDS, 'claude-fancy-question.jsonl')],
  ['claude', join(RECORDS, 'claude-fancy-rewind.jsonl')],
  ['claude', join(RECORDS, 'claude-merged-delivery-4661.jsonl')],
  ['codex', join(FIXTURES, 'codex-rollout.jsonl')],
  ['codex', join(FIXTURES, 'codex-steered-rollout.jsonl')],
  ['codex', join(FIXTURES, 'codex-rolled-back.jsonl')],
];

describe('render-verify state layer: a record read while written equals it read whole', () => {
  for (const [harness, path] of CORPUS) {
    it(path.split('/').at(-1)!, { timeout: 60_000 }, async () => {
      const record = await decodeRecord(harness, path);
      expect(record.ops.length).toBeGreaterThan(0);
      const whole = await createSessionTimeline(handFedSource(record.locator, record.ops).source, timelineOptions(harness));
      const cold = (await whole.getSnapshot({ limit: 500 })).turns;
      whole.dispose();
      const recordOrder = userTexts(cold);
      const ops = record.ops;

      await fc.assert(fc.asyncProperty(
        fc.scheduler(),
        // Where tail reads cut the record.
        fc.uniqueArray(fc.integer({ min: 1, max: Math.max(1, ops.length - 1) }), { maxLength: Math.min(12, ops.length) }),
        // The person's messages the host shows queued before the record holds them.
        fc.uniqueArray(fc.nat({ max: Math.max(0, recordOrder.length - 1) }), { maxLength: 3 }),
        async (s, cuts, queued) => {
          const bounds = [0, ...[...cuts].sort((a, b) => a - b), ops.length];
          const reads = bounds.slice(1).map((end, k) => ops.slice(bounds[k], end));
          const fed = handFedSource(record.locator);
          const timeline = await createSessionTimeline(fed.source, timelineOptions(harness));
          try {
            timeline.subscribe(null, async () => stateRules((await timeline.getSnapshot({ limit: 500 })).turns, recordOrder));
            // A record only grows at its end, so reads are a sequence; the host's queue moves on its own.
            const grown = s.scheduleSequence(reads.map((read, k) => ({ label: `read#${k} (${read.length})`, builder: async () => { fed.push(read); } })));
            const queue = queued.filter((k) => recordOrder[k]).map((k) => s.schedule(Promise.resolve(), `queue "${recordOrder[k]!.slice(0, 24)}"`)
              .then(() => timeline.syncQueuedPrompts([{ id: `queued-${k}`, text: recordOrder[k]! }])));
            const cleared = s.schedule(Promise.resolve(), 'queue cleared').then(() => timeline.syncQueuedPrompts([]));
            await s.waitFor(Promise.all([grown.task, ...queue, cleared]));
            timeline.syncQueuedPrompts([]);
            const live = (await timeline.getSnapshot({ limit: 500 })).turns;
            stateRules(live, recordOrder);
            expect(comparable(live)).toEqual(comparable(cold));
          } finally { timeline.dispose(); }
        },
      ), runSettings(100));
    });
  }
});
