/**
 * Render-verify v2, state layer: the `said` element (something a person sent) judged by the model (model/said-model.ts)
 * on α (model/alpha.ts) against the evidence (model/evidence.ts), through the code the session page runs.
 *
 * Truth is what the page is given: the record read so far, read by the product timeline (createSessionTimeline), and
 * the host's queue (`LifeView`). The host lists a row while it is queued or dispatching and drops it once the agent took
 * it (session-pending.ts `unaccepted`); fast-check picks how the host's steps interleave with the record's reads. Each
 * update goes through the host's projection (its inserts, `InsertPlaces` from `lifeInserts`, drawn by the timeline as the
 * host's does, #5882: the page keeps no copy of a host row) and the page's
 * (the runtime's running turn split off as the host does, `splitActiveTurn(turns, activeTurnId)`, then
 * `withHeldDeliveries` with one cache across updates, `withContinuedActiveTurn`, `activeTurnWithInputs`), as
 * ChatRoot does; a page opened on the same truth is drawn beside it for layer 3. The runtime moves to its next turn on
 * its own clock, so the record can open a turn the runtime has not reached.
 *
 * A delivery's copy can also never come (a lost echo: the line is not written). Per run fast-check may pick one delivery
 * alone on its line to be lost: the record never gets that line, and the host lets its row go after dispatch without it
 * (the case #4855 fixed: a spinner left on a delivery the host settled and the record never copied).
 *
 * RV_RECORD=<path> writes the moves the run walked (edge, count, first example) for review into the edge table.
 * Rules in REPORT print their first finding per record and stay green until reproduced in the product (see the PR body).
 */
import fc from 'fast-check';
// The timeline's reducer writes with Immer patches: session-core registers the plugin for its own tests here.
import '../../../../session-core/vitest.setup';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '@session-chat/model';
import { activeTurnWithInputs, withHeldDeliveries, withPageRows, type HeldDeliveryCache, type PendingPrompt } from '@session-chat/state/pending-prompt';
import { withContinuedActiveTurn } from '@session-chat/state/conversation-segments';
import { createSessionTimeline } from '../../../../session-core/src/session-record/timeline';
import { splitActiveTurn } from '../../../../session-core/src/session-record/runtime-turn';
import { decodeRecord, FIXTURES, handFedSource, isReset, RECORDS, runSettings, timelineOptions, type DecodedRecord } from '../../../../session-core/tooling/render-verify/record-ops';
import { InsertPlaces } from '../../../../session-core/src/session-record/inserts';
import { lifeInserts, type LifeView } from '../../../../../apps/desktop/src/session/shared/core/sessions/session-life';
import { alphaFromTurns, type Element } from './model/alpha';
import { claudeEvidence, type SaidFact } from './model/evidence';
import { EDGES, REWIND, arrivalOrder, equivalence, judge, moves, placeKept, queueOrder, recordOrder, shows, type HostRow, type Move, type Truth, type Violation } from './model/said-model';

/** Rules whose findings are reported, not failed: each waits on a reproduction in the product (see the PR body). */
/**
 * Reported, not failed:
 * - record-order: the product bug F5, reproduced in the product (12-07 juma3 r2/r4/r5): deliveries taken in after the
 *   final answer open a turn the runtime has not reached, and it is drawn above the turn still running. A fix is in
 *   progress; this goes back to the gate when it lands.
 * - arrival-order: holds F5 too (its turn is drawn above one that arrived first); gated with record-order once the fix lands.
 * - edge-place, queue-order: candidates not reproduced yet.
 */
const REPORT = (process.env.RV_REPORT ?? 'record-order,arrival-order,queue-order,edge-place').split(',').filter(Boolean);
const reported = (rule: string) => REPORT.some((r) => rule === r || rule.startsWith(`${r} `));

type Row = 'none' | 'queued' | 'dispatching' | 'gone';
const NEXT: Record<Row, Row | null> = { none: 'queued', queued: 'dispatching', dispatching: 'gone', gone: null };
const ORDER: readonly Row[] = ['none', 'queued', 'dispatching', 'gone'];

/** A fact placed in the decoded stream: its first and last ops, and the reset that drops it if a rewind does. */
type Placed = SaidFact & { from: number; at: number; droppedAt: number;
  /** When its line was written (the record's timestamp). */
  time: number };
/** A delivery the host sends: one source id, its envelope as the host holds it. */
type Sent = { fact: Placed; text: string; sentAt: number;
  /** The op of the typed line that opens the turn it lands in: the host queues it once the page has that turn. */
  turnAt: number };

function place(record: DecodedRecord): { facts: Placed[]; sent: Sent[] } {
  const rows = record.lines.map((line) => JSON.parse(line) as { uuid?: string; timestamp?: string; message?: { content?: unknown }; attachment?: { prompt?: unknown } });
  const facts = claudeEvidence(record.lines).flatMap((fact) => {
    // A line is complete at its last entry, but the reader can draw earlier parts separately (#4661).
    const holds = (i: number) => { const op = record.ops[i]!; return !isReset(op) && !!fact.uuid && op.key.includes(fact.uuid); };
    const first = record.ops.findIndex((_, i) => holds(i));
    if (first < 0) return [];
    const nextReset = record.ops.findIndex((op, i) => i > first && isReset(op));
    let at = first;
    for (let i = first; i < (nextReset < 0 ? record.ops.length : nextReset); i += 1) if (holds(i)) at = i;
    const reset = record.ops.findIndex((op, i) => i > at && isReset(op));
    return [{ ...fact, time: Date.parse(rows[fact.line]!.timestamp ?? ''), from: first, at, droppedAt: fact.rewound ? (reset < 0 ? Infinity : reset) : Infinity }];
  });
  const sent = facts.filter((fact) => !fact.id.startsWith('typed:')).map((fact) => {
    const raw = JSON.stringify(rows[fact.line]);
    const envelope = JSON.parse(`"${new RegExp(`<gugu_delivery\\b[^>]*msg=\\\\"msg:${fact.id}\\\\"[\\s\\S]*?<\\/gugu_delivery>`).exec(raw)![0]}"`) as string;
    const opener = facts.filter((f) => f.id.startsWith('typed:') && f.line < fact.line).at(-1);
    return { fact, text: envelope, sentAt: Date.parse(rows[fact.line]!.timestamp ?? '') - 1_000, turnAt: opener?.at ?? -1 };
  });
  return { facts, sent };
}

const hostView = (sent: readonly Sent[], rows: readonly Row[]): LifeView => {
  const items = sent.flatMap((s, i) => rows[i] === 'queued' || rows[i] === 'dispatching'
    ? [{ seq: i + 1, messageId: s.fact.id, preview: s.fact.words, text: s.text, kind: 'inbox-batch', state: rows[i], failure: null, sentAt: s.sentAt }] : []);
  return { sessionId: 'rv', version: 1, kind: 'ready', stage: null, pending: { count: items.length, items }, hold: null, failure: null,
    lastExit: null, processExited: false, nativeSession: null } as unknown as LifeView;
};

/** `activeTurnId`: the turn the runtime says is running, as the session page's host passes it (null: none). */
function draw(turns: readonly TranscriptTurn[], incoming: readonly PendingPrompt[], cache: HeldDeliveryCache, activeTurnId: string | null): Element[] {
  const { settled, active } = splitActiveTurn(turns as TranscriptTurn[], activeTurnId);
  const projected = withContinuedActiveTurn(withPageRows(withHeldDeliveries(settled, active, undefined, cache), incoming));
  const tail = activeTurnWithInputs(projected.active, null, projected.waiting, settled);
  return alphaFromTurns([...projected.committed, ...(tail ? [tail] : [])]);
}

/** Moves walked across the whole run (recording mode). */
const walked = new Map<Move, { count: number; example: string }>();
const findings = new Map<string, string>();
afterAll(() => {
  if (process.env.RV_RECORD) writeFileSync(process.env.RV_RECORD, JSON.stringify({ moves: Object.fromEntries(walked), findings: Object.fromEntries(findings) }, null, 2));
  for (const [rule, detail] of findings) console.warn(`[render-verify report] ${rule}: ${detail}`);
});

/** `runtime`: which of the record's turns (by order) the runtime says is running; past the last one = none running. */
/** `lost`: the delivery (index into `sent`) whose copy never comes this run, or -1. */
type Model = { read: number; rows: Row[]; runtime: number; lost: number };
type Real = {
  name: string; record: DecodedRecord; facts: Placed[]; sent: Sent[];
  push: (ops: DecodedRecord['ops']) => void;
  timeline: Awaited<ReturnType<typeof createSessionTimeline>>;
  /** Where the host placed each message it held (`session-inserts.ts`), and the turns it was told ended. */
  places: InsertPlaces; ended: Set<string>; cache: HeldDeliveryCache; shown: Element[];
  /** The record's turns in order, read whole: the runtime names its running turn by the record's id for it. */
  turnIds: string[];
  /** Per turn: opened by input the agent took in by itself (deliveries after its final answer), not by a prompt sent. */
  takenIn: boolean[];
  /** The ops this run's record never gets (the lost delivery's line). */
  skip: ReadonlySet<number>;
};

const kept = (ops: DecodedRecord['ops'], from: number, skip: ReadonlySet<number>) => ops.filter((_, k) => !skip.has(from + k));

async function update(m: Model, r: Real): Promise<void> {
  const view = hostView(r.sent, m.rows);
  const read = (await r.timeline.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
  // The runtime started every turn a prompt it sent opened: it is at most one behind, and only when the newest turn was
  // opened by input the agent took in by itself.
  const newest = read.length - 1;
  m.runtime = Math.max(m.runtime, newest - (r.takenIn[newest] ? 1 : 0));
  const activeTurnId = r.turnIds[m.runtime] ?? null;
  // The host: told each turn that ended, then every message it holds against the turn running now.
  for (const one of read) if (one.id !== activeTurnId && one.outcome && !r.ended.has(one.id)) { r.ended.add(one.id); r.places.ended(one); }
  // This timeline is fed no runtime turn (it reads the record alone): a message is placed in none, it stands on its own
  // until the turn that took it ends with it.
  r.places.hold(lifeInserts(view), null);
  r.timeline.syncInserts(r.places.list());
  const turns = (await r.timeline.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
  const live = draw(turns, [], r.cache, activeTurnId);
  const opened = await createSessionTimeline(handFedSource(r.record.locator, kept(r.record.ops.slice(0, m.read), 0, r.skip)).source, timelineOptions('claude'));
  opened.syncInserts(r.places.list());
  const openedTurns = (await opened.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
  opened.dispose();
  const cold = draw(openedTurns, [], new WeakMap(), activeTurnId);
  const host = new Map<string, HostRow>(r.sent.flatMap((s, i) => m.rows[i] === 'none' ? [] : [[s.fact.id, m.rows[i] as HostRow]]));
  const truth: Truth = { record: r.facts.filter((f) => f.from < m.read).map((f) => ({ ...f, rewound: m.read > f.droppedAt, partial: f.at >= m.read })), host };
  const where = `${r.name}: host ${m.rows.join('/') || '-'}, record ${m.read}/${r.record.ops.length}, runtime turn ${m.runtime}`;
  // An element arrived when the record wrote its line, else when the host was handed it.
  const arrival = (e: Element) => {
    const fact = truth.record.find((f) => !f.rewound && shows(e, f)) as Placed | undefined;
    if (fact) return Number.isNaN(fact.time) ? undefined : fact.time;
    return r.sent.find((s) => e.id.split(',').includes(s.fact.id))?.sentAt;
  };
  const found: Violation[] = [...judge(live, truth), ...recordOrder(live, truth), ...queueOrder(live, truth), ...arrivalOrder(live, arrival),
    // A taken element's only evidence is the host's insert, which a page opened now is given too (#5882).
    ...equivalence(live, cold)];
  for (const { id, move, was } of moves(r.shown, live)) {
    const rewound = !!was && truth.record.some((f) => f.rewound && shows(was, f));
    const seen = walked.get(move) ?? { count: 0, example: where };
    walked.set(move, { ...seen, count: seen.count + 1 });
    if (!EDGES.has(move) || (REWIND.has(move) && !rewound)) found.push({ layer: 1, rule: 'edge', detail: `${id} moved ${move}` });
  }
  found.push(...placeKept(r.shown, live));
  r.shown = live;
  for (const v of found) {
    // Reported by rule, record and element: a version of the product is told apart from dev by one dev never shows.
    if (reported(v.rule)) { const key = `${v.rule} @ ${r.name} # ${v.detail.split(' ')[0]}`; if (!findings.has(key)) findings.set(key, `${v.detail}; ${where}`); continue; }
    throw new Error(`layer ${v.layer} ${v.rule}: ${v.detail}; ${where}`);
  }
}

/**
 * Ops the record may hold now: never a delivery's line before the agent took it in. At arrival Claude writes only a
 * `queue-operation enqueue` line (no entry the reader draws); the delivery's own copy (a user line, or a queued_command
 * attachment when it steers a running turn) is written when the agent takes it in (12-08 juma3 ST2/SX2, dc28fb3f): the
 * host has handed it over by then (dispatching).
 */
const readLimit = (m: Model, sent: readonly Sent[], total: number) =>
  Math.min(total, ...sent.flatMap((s, i) => (m.rows[i] === 'none' || m.rows[i] === 'queued' ? [s.fact.from] : [])));

class Read implements fc.AsyncCommand<Model, Real> {
  constructor(readonly n: number) {}
  check = () => true;
  async run(m: Model, r: Real) {
    const limit = readLimit(m, r.sent, r.record.ops.length);
    let end = Math.min(m.read + this.n, limit);
    if (end <= m.read) return;
    // A reset and its entries arrive together. If they cross the dispatch boundary, leave the whole batch unread.
    while (end < limit && r.record.glued.has(end)) end += 1;
    while (end > m.read && r.record.glued.has(end)) end -= 1;
    if (end === m.read) return;
    const batch = kept(r.record.ops.slice(m.read, end), m.read, r.skip);
    if (batch.length) r.push(batch);
    m.read = end;
    await update(m, r);
  }
  toString = () => `read(${this.n})`;
}

/**
 * The source reports entries it already reported (a polling re-read, a forked copy: timeline.ts dedupes by key): the
 * last `n` ops read, again. A read of the record's file is not exactly-once.
 */
class Reread implements fc.AsyncCommand<Model, Real> {
  constructor(readonly n: number) {}
  check = () => true;
  async run(m: Model, r: Real) {
    const from = Math.max(0, m.read - this.n);
    // Only entries since the last reset: a reset starts a new reading of the record.
    const batch = kept(r.record.ops.slice(from, m.read), from, r.skip);
    const last = batch.findLastIndex((op) => isReset(op));
    const again = batch.slice(last + 1);
    if (!again.length) return;
    r.push(again);
    await update(m, r);
  }
  toString = () => `reread(${this.n})`;
}

/**
 * The runtime moves on to the next turn: it ended the one it ran (and starts the next, if the record has one). It runs
 * on its own clock: the record may already have opened the next turn while the runtime still runs the one before
 * (12-07 juma3 r5: deliveries taken in after the final answer open a turn the runtime has not reached).
 */
class Runtime implements fc.AsyncCommand<Model, Real> {
  check = () => true;
  async run(m: Model, r: Real) {
    if (m.runtime >= r.turnIds.length) return;
    m.runtime += 1;
    await update(m, r);
  }
  toString = () => 'runtime-next';
}

class Host implements fc.AsyncCommand<Model, Real> {
  constructor(readonly d: number) {}
  // The host works its queue in order: no row gets ahead of the one before it. A row is queued once the page has the
  // turn it lands in (RV_LAG=1 lifts this: the page then may lag the record by a whole turn, the F2/F3 candidates).
  check = (m: Readonly<Model>) => this.d < m.rows.length && NEXT[m.rows[this.d]!] !== null
    && (this.d === 0 || ORDER.indexOf(m.rows[this.d - 1]!) > ORDER.indexOf(m.rows[this.d]!));
  // The receipt stays in flight until the record has the delivery's copy: the host lets a row go only then (12-07 juma3:
  // no settled-before-recorded receipt in any trial).
  ready = (m: Model, r: Real) => m.rows[this.d] === 'dispatching' ? this.d === m.lost || m.read > r.sent[this.d]!.fact.at
    : m.rows[this.d] !== 'none' || !!process.env.RV_LAG || m.read > r.sent[this.d]!.turnAt;
  async run(m: Model, r: Real) {
    if (!this.ready(m, r)) return;
    // Queueing is one row at a time; the agent takes in at one tool boundary everything queued (product, 12-07 juma3
    // r1: every queued_command dequeued in the same millisecond), so a dispatch or a release moves the whole cohort.
    const from = m.rows[this.d]!;
    if (from === 'none') m.rows[this.d] = 'queued';
    else if (from === 'dispatching') m.rows = m.rows.map((row, i) => (row === 'dispatching' && (i === m.lost || m.read > r.sent[i]!.fact.at) ? 'gone' : row));
    else m.rows = m.rows.map((row) => (row === from ? NEXT[row]! : row));
    await update(m, r);
  }
  toString = () => `host#${this.d}`;
}

async function readWholeShape(record: DecodedRecord, skip: ReadonlySet<number>) {
  const whole = await createSessionTimeline(handFedSource(record.locator, kept(record.ops, 0, skip)).source, timelineOptions('claude'));
  try {
    const turns = (await whole.getSnapshot({ limit: 500 })).turns;
    return { skip, turnIds: turns.map((turn) => turn.id),
      takenIn: turns.map((turn, i) => i > 0 && (turn.items.find((item) => item.kind === 'message' && item.role === 'user') as { text: string } | undefined)?.text.trimStart().startsWith('<gugu_delivery') === true) };
  } finally { whole.dispose(); }
}

async function openScenario(name: string, record: DecodedRecord, facts: Placed[], sent: Sent[], lost: number,
  shape: Awaited<ReturnType<typeof readWholeShape>>) {
  const fed = handFedSource(record.locator);
  const timeline = await createSessionTimeline(fed.source, timelineOptions('claude'));
  // The lost delivery's fact is not in this run's record: the truth never holds it.
  const said = lost < 0 ? facts : facts.filter((f) => f !== sent[lost]!.fact);
  const real: Real = { name, record, facts: said, sent, push: fed.push, timeline, places: new InsertPlaces(), ended: new Set(), cache: new WeakMap(), shown: [], ...shape };
  const model: Model = { read: 0, rows: sent.map(() => 'none'), runtime: 0, lost };
  return { model, real };
}

const CORPUS = [
  ...['claude-fancy-crowd.jsonl', 'claude-fancy-question.jsonl', 'claude-fancy-rewind.jsonl', 'claude-merged-delivery-4661.jsonl'].map((n) => join(RECORDS, n)),
  ...['claude-session.jsonl', 'claude-steered-session.jsonl', 'claude-rewound-session.jsonl', 'claude-revert-resend.jsonl', 'claude-revert-noresend.jsonl', 'claude-final-fragments.jsonl'].map((n) => join(FIXTURES, n)),
];

describe('render-verify v2 state layer: said', () => {
  it('does not read a delivery fragment before dispatch or acknowledge it before the last fragment', async () => {
    const name = 'claude-fancy-crowd.jsonl';
    const record = await decodeRecord('claude', join(RECORDS, name), name);
    const { facts, sent } = place(record);
    // The shrunk RV_SEED=-1482013322 example reaches the first fragment of this four-op line before queueing it.
    const delivery = sent[2]!;
    expect(delivery.fact).toMatchObject({ uuid: 'crow-0010', from: 9, at: 12 });
    const { model, real } = await openScenario(name, record, facts, sent, -1, await readWholeShape(record, new Set()));
    try {
      await fc.asyncModelRun(() => ({ model, real }), [
        new Read(2), new Host(0), new Host(1), new Host(0), new Read(3), new Read(5), new Host(2),
      ]);
      expect(model.rows[2]).toBe('queued');
      expect(model.read).toBe(delivery.fact.from);
      await new Read(1).run(model, real);
      expect(model.read).toBe(delivery.fact.from);

      await new Host(3).run(model, real);
      await new Host(2).run(model, real);
      await new Read(1).run(model, real);
      expect(model.read).toBe(delivery.fact.from + 1);
      expect(model.rows[2]).toBe('dispatching');
      expect(new Host(2).ready(model, real)).toBe(false);
      await new Read(delivery.fact.at - delivery.fact.from).run(model, real);
      expect(model.read).toBe(delivery.fact.at + 1);
      expect(new Host(2).ready(model, real)).toBe(true);
    } finally { real.timeline.dispose(); }
  });

  for (const path of CORPUS) {
    const name = path.split('/').at(-1)!;
    it(name, { timeout: 120_000 }, async () => {
      const record = await decodeRecord('claude', path, name);
      const { facts, sent } = place(record);
      expect(facts.length, 'E found nothing a person said').toBeGreaterThan(0);
      // Deliveries that may be lost: alone on their line, never rewound (a lost line has no later copy to drop).
      const losable = sent.flatMap((s, i) => !!s.fact.uuid && !s.fact.rewound && facts.filter((f) => f.line === s.fact.line).length === 1 ? [i] : []);
      const skipOf = (lost: number) => new Set(lost < 0 ? [] : record.ops.flatMap((op, k) => !isReset(op) && op.key.includes(sent[lost]!.fact.uuid!) ? [k] : []));
      // The record's turns read whole, per choice of lost delivery (a lost line that opened a turn leaves no such turn).
      const shapes = new Map<number, Awaited<ReturnType<typeof readWholeShape>>>();
      for (const lost of [-1, ...losable]) shapes.set(lost, await readWholeShape(record, skipOf(lost)));
      await fc.assert(fc.asyncProperty(
        losable.length ? fc.option(fc.constantFrom(...losable), { nil: -1 }) : fc.constant(-1),
        fc.commands([
          fc.integer({ min: 1, max: 6 }).map((n) => new Read(n)),
          fc.constant(new Runtime()),
          fc.integer({ min: 1, max: 4 }).map((n) => new Reread(n)),
          ...(sent.length ? [fc.nat({ max: sent.length - 1 }).map((d) => new Host(d))] : []),
        ], { maxCommands: 40 }),
        async (lost, commands) => {
          const { model, real } = await openScenario(name, record, facts, sent, lost, shapes.get(lost)!);
          try {
            await fc.asyncModelRun(() => ({ model, real }), commands);
            // Then everything lands: the host sends the rest, the record is read to its end.
            // Queue what is left (a line can carry several deliveries: all are queued before the record holds it), then
            // let each go once the record has its copy. A read held back by a queued delivery's line waits for the host
            // to hand the queue over (the agent takes it in).
            for (let i = 0; i < sent.length; i += 1) {
              if (model.rows[i] !== 'none') continue;
              while (model.read <= sent[i]!.turnAt) {
                const before = model.read;
                await new Read(sent[i]!.turnAt + 1 - model.read).run(model, real);
                if (model.read !== before) continue;
                const queued = model.rows.indexOf('queued');
                if (queued < 0) throw new Error(`driver: record held back at ${model.read} with nothing queued`);
                await new Host(queued).run(model, real);
              }
              await new Host(i).run(model, real);
              if (model.rows[i] === 'none') throw new Error(`driver: host row ${i} cannot be queued`);
            }
            for (let i = 0; i < sent.length; i += 1) {
              while (model.rows[i] !== 'gone') {
                const was = model.rows[i];
                if (was === 'dispatching' && i !== lost && model.read <= sent[i]!.fact.at) await new Read(sent[i]!.fact.at + 1 - model.read).run(model, real);
                await new Host(i).run(model, real);
                if (model.rows[i] === was) throw new Error(`driver: host row ${i} cannot move from ${was}`);
              }
            }
            await new Read(record.ops.length).run(model, real);
            while (model.runtime < real.turnIds.length) await new Runtime().run(model, real);
          } finally { real.timeline.dispose(); }
        },
      ), runSettings(100));
    });
  }
});
