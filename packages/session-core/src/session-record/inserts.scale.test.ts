import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { undelivered, type SessionRecordSource, type TimelineInsert } from './contract';
import { InsertPlaces, drawnWith } from './inserts';
import { createSessionTimeline } from './timeline';

/**
 * A long-running session: two messages delivered per turn, one opening it, one arriving mid-turn (kept where it stands).
 * An update of the turn that runs now must not cost more for every message the session was ever sent: each delivery's
 * identity is read once and looked up, not compared again with every message of the turn on every update.
 */
const body = 'x'.repeat(1500);
const envelope = (n: number) => renderDeliveryEnvelope({ route: 'chat', from: 'Peer', fromType: 'agent', fromId: 'user:peer',
  chat: 'room', messageId: `msg:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, at: '2026-12-01 04:00 UTC+0', content: `${body} ${n}` });
const insert = (n: number): TimelineInsert => ({ id: `11111111-0000-4000-8000-${String(n).padStart(12, '0')}`, text: envelope(n), sentAt: n, delivery: { state: 'receiving' as const } });
const tool = (id: string): TranscriptItem => ({ kind: 'execute-tool-call', id, seq: 1, toolCallId: id, title: id, status: 'done' });
const says = (id: string): TranscriptItem => ({ kind: 'message', id, seq: 2, role: 'assistant', text: `said ${id}` });
const echo = (n: number): TranscriptItem => ({ kind: 'message', id: `native-${n}`, seq: 3, role: 'user', text: envelope(n) });
/** Turn `t`, opened by delivery 2t, taking delivery 2t+1 mid-turn; `upTo` its items as far as streamed (all: ended). */
const turnOf = (t: number, upTo = Infinity): TranscriptTurn => {
  const items = [echo(2 * t), tool(`t${t}a`), says(`t${t}b`), tool(`t${t}c`), echo(2 * t + 1), tool(`t${t}d`), says(`t${t}e`)];
  return { id: `turn-${t}`, seq: 0, initiator: 'agent', startedAt: 1000 * t + 1, items: items.slice(0, upTo),
    ...(upTo === Infinity ? { endedAt: 1000 * t + 900, outcome: { kind: 'done' as const } } : {}) };
};
/** The runtime's turn as the host gets it on each update: parsed afresh, so every text is a new string. */
const fresh = (turn: TranscriptTurn): TranscriptTurn => JSON.parse(JSON.stringify(turn)) as TranscriptTurn;

/** The host's places after `turns` ended turns, the way `session-inserts.ts` keeps them. */
function hostAfter(turns: number): InsertPlaces {
  const places = new InsertPlaces();
  // Every tenth turn leaves a message its agent never got (failed, or lost to a restart): the host holds it on.
  const failed: TimelineInsert[] = [];
  for (let t = 0; t < turns; t += 1) {
    if (t % 10 === 9) failed.push({ ...insert(1_000_000 + t), delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } });
    places.hold([...failed, insert(2 * t)], null);
    places.hold(failed, fresh(turnOf(t, 3)));
    places.hold([...failed, insert(2 * t + 1)], fresh(turnOf(t, 4)));
    places.hold(failed, fresh(turnOf(t, 5)));
    places.ended(turnOf(t));
  }
  return places;
}

/** A tick of the running turn's copy (`running-turns.ts`: hold, then `turnAsDrawn`), after `turns` turns. */
function hostTicks(turns: number): () => void {
  const places = hostAfter(turns);
  const failed = places.list().flatMap((one) => (undelivered(one.insert) ? [one.insert] : []));
  const running = turnOf(turns, 5);
  return () => {
    const turn = fresh(running);
    places.hold(failed, turn);
    drawnWith(turn, places.list());
  };
}

/** An update of the running turn on an open timeline after `turns` turns; `assembled`: how often it drew its turns. */
async function timelineTicks(turns: number, inserts = true): Promise<{ tick: () => void; assembled: () => number; dispose: () => void }> {
  let sink!: Parameters<SessionRecordSource['start']>[0];
  const source: SessionRecordSource = { locator: { harness: 'codex', providerSessionId: 'record', roots: [] }, async start() {}, stop() {} };
  const journal = { locator: source.locator, async start(to: typeof sink) { sink = to; }, stop() {} } as SessionRecordSource;
  const timeline = await createSessionTimeline(source, { sessionId: 'session', journal });
  const ended = Array.from({ length: turns }, (_, t) => turnOf(t));
  sink.onEntries(ended.map((one) => ({ key: `gugu:${one.id}@${one.startedAt}`, at: one.endedAt!, committed: one })) as Parameters<typeof sink.onEntries>[0]);
  if (inserts) timeline.syncInserts(hostAfter(turns).list());
  const counted = timeline as unknown as { currentTurns(): TranscriptTurn[] };
  const original = counted.currentTurns.bind(counted);
  let assembled = 0;
  counted.currentTurns = () => { assembled += 1; return original(); };
  let round = 0;
  // The runtime's turn as it streams: a new object each time, its texts new strings.
  const streamed = [3, 4, 5].map((upTo) => turnOf(turns, upTo));
  return { tick: () => timeline.syncActiveTurn(fresh(streamed[round++ % 3]!)), assembled: () => assembled, dispose: () => timeline.dispose() };
}

/**
 * ms of `tick`: the median, and the fastest run, which the bounds use: other work on the machine only ever adds to a
 * run, so the fastest is the one closest to what the tick itself costs.
 */
function timed(tick: () => void, rounds = 21): { median: number; fastest: number } {
  const runs: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const start = performance.now();
    tick();
    runs.push(performance.now() - start);
  }
  runs.sort((a, b) => a - b);
  return { median: runs[Math.floor(rounds / 2)]!, fastest: runs[0]! };
}

describe('a long-running session', () => {
  it('costs a running turn about the same per update however many messages it was sent before', async () => {
    const sizes = [100, 200, 400, 800];
    const rows = [];
    for (const turns of sizes) {
      const host = timed(hostTicks(turns));
      const open = await timelineTicks(turns);
      try {
        const before = open.assembled();
        const ms = timed(open.tick);
        rows.push({ turns, delivered: 2 * turns, host, open: ms, assembles: (open.assembled() - before) / 21 });
      } finally { open.dispose(); }
    }
    if (process.env.GUGU_INSERTS_SCALE) {
      console.table(rows.map((row) => ({ turns: row.turns, delivered: row.delivered, 'host ms/tick': row.host.median.toFixed(3),
        'timeline ms/update': row.open.median.toFixed(3), 'currentTurns/update': row.assembles })));
    }
    // 8x the history. Work per update that grows with every message ever delivered (deliveries x messages compared)
    // shows as 8x or more; a host tick does not depend on the history at all.
    expect(rows.at(-1)!.host.fastest / Math.max(rows[0]!.host.fastest, 0.05)).toBeLessThan(3);
    // A timeline update draws the turns in memory, which grow with them; the inserts held add little to that.
    const bare = await timelineTicks(sizes.at(-1)!, false);
    try {
      expect(rows.at(-1)!.open.fastest / Math.max(timed(bare.tick).fastest, 0.05)).toBeLessThan(3);
    } finally { bare.dispose(); }
  }, 120_000);
});

it('does not recheck all the inputs on an unchanged notification or an assistant-only change', async () => {
  let sink!: Parameters<SessionRecordSource['start']>[0];
  const source: SessionRecordSource = { locator: { harness: 'codex', providerSessionId: 'record', roots: [] }, async start() {}, stop() {} };
  const timeline = await createSessionTimeline(source, {
    sessionId: 'fixed', journal: { ...source, async start(events) { sink = events; } },
  });
  try {
    const history = Array.from({ length: 100 }, (_, i) => turnOf(i));
    sink.onEntries(history.map(committed => ({ key: committed.id, committed })));
    let reads = 0;
    const pending = insert(8888);
    const inputs = [{ place: null, insert: { ...pending, get text() { reads++; return pending.text; } } }];
    timeline.syncInserts(inputs);
    const running = turnOf(100, 4);
    timeline.syncActiveTurn(fresh(running));
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    timeline.syncInserts(inputs);
    expect(reads).toBe(0);
    timeline.syncActiveTurn(fresh({ ...running, items: [...running.items, says('next')] }));
    expect(reads).toBe(0);
    // Its real message arriving must still replace the placeholder.
    timeline.syncActiveTurn({ ...running, items: [...running.items, echo(8888)] });
    expect((await timeline.getSnapshot()).turns.some(t => t.id === 'pending:' + pending.id + ':turn')).toBe(false);
  } finally { timeline.dispose(); }
});
