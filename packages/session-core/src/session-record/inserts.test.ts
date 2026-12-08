import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource, TimelineInsert } from './contract';
import { continues, InsertPlaces, placeInsert, withInserts } from './inserts';
import { withJournalTurns } from './journal-turns';
import { withDrawnTurns } from './runtime-turn';
import { createSessionTimeline } from './timeline';

const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
  messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content: 'hello' });
const insert = (id: string, text = envelope(id)): TimelineInsert => ({ id, text, sentAt: 4000 });
const tool = (id: string): TranscriptItem => ({ kind: 'execute-tool-call', id, seq: 1, toolCallId: id, title: id, status: 'done' });
const says = (id: string, text: string): TranscriptItem => ({ kind: 'message', id, seq: 2, role: 'assistant', text });
const echo = (id: string, text: string): TranscriptItem => ({ kind: 'message', id, seq: 3, role: 'user', text });
const turn = (items: TranscriptItem[]): TranscriptTurn => ({ id: 'running', seq: 1, initiator: 'user', startedAt: 1000, items });
const ids = (shown: TranscriptTurn) => shown.items.map((item) => item.id);

describe('an insert stands where its turn ended when it arrived', () => {
  it('keeps what was drawn above it and what comes later below it', () => {
    const before = turn([tool('before')]);
    const placed = [placeInsert(insert('a'), before)];
    const later = turn([tool('before'), tool('after')]);
    expect(ids(withInserts(later, placed, [insert('a')]))).toEqual(['before', 'a', 'after']);
    expect(later.items.map((item) => item.id)).toEqual(['before', 'after']);
  });

  it('puts inserts that arrived at the same place in the order they arrived', () => {
    const before = turn([tool('before')]);
    const placed = [placeInsert(insert('a'), before), placeInsert(insert('b'), before)];
    const shown = withInserts(turn([tool('before'), tool('after')]), placed, placed.map((one) => one.insert));
    expect(ids(shown)).toEqual(['before', 'a', 'b', 'after']);
    expect(shown.items.map((item) => item.seq)).toEqual([1, 1, 1, 1]);
  });

  it('splits a growing tool group at the child it had then, both halves keeping their children', () => {
    const group = { kind: 'tool-group' as const, id: 'group', seq: 1, label: 'work', groupKind: 'read-batch' as const, status: 'running' as const };
    const placed = [placeInsert(insert('a'), turn([{ ...group, children: [tool('before')] } as TranscriptItem]))];
    const shown = withInserts(turn([{ ...group, children: [tool('before'), tool('after')] } as TranscriptItem]), placed, [insert('a')]);
    expect(ids(shown)).toEqual(['group', 'a', 'group@a']);
    expect(shown.items.flatMap((item) => (item.kind === 'tool-group' ? [item.children.map((child) => child.id)] : []))).toEqual([['before'], ['after']]);
  });

  it('makes what an agent message grows by afterwards a message of its own below the insert', () => {
    const placed = [placeInsert(insert('a'), turn([says('answer', 'Half an ')]))];
    const shown = withInserts(turn([says('answer', 'Half an answer.')]), placed, [insert('a')]);
    expect(shown.items.map((item) => [item.id, 'text' in item ? item.text : null])).toEqual([
      ['answer', 'Half an '], ['a', envelope('a')], ['answer~a', 'answer.']]);
  });

  it('does not draw the message again where its harness wrote it into the turn later', () => {
    const placed = [placeInsert(insert('a'), turn([tool('before')]))];
    const shown = withInserts(turn([tool('before'), tool('after'), echo('native', envelope('a')), tool('last')]), placed, [insert('a')]);
    expect(ids(shown)).toEqual(['before', 'a', 'after', 'last']);
  });

  it('takes the harness message as the element when it stands right where the insert does', () => {
    const placed = [placeInsert(insert('a'), turn([tool('before')]))];
    expect(ids(withInserts(turn([tool('before'), echo('native', envelope('a')), tool('after')]), placed, [insert('a')]))).toEqual(['before', 'native', 'after']);
  });

  it('leaves out, in a later turn, the harness copy of an insert drawn elsewhere', () => {
    expect(ids(withInserts(turn([echo('native', envelope('a')), tool('work')]), [], [insert('a')]))).toEqual(['work']);
  });
});

describe('the timeline draws the inserts its host holds', () => {
  const source: SessionRecordSource = { locator: { harness: 'codex', providerSessionId: 'record', roots: [] }, async start() {}, stop() {} };
  type Timeline = Awaited<ReturnType<typeof createSessionTimeline>>;
  const shown = (timeline: Timeline) => timeline.getSnapshot().turns.map((one) => [one.id, ...one.items.map((item) => item.id)]);
  // The host: it places each insert it holds against the turn that runs, and tells the timeline where each stands.
  const host = (timeline: Timeline) => {
    const places = new InsertPlaces();
    return (inserts: TimelineInsert[], running: TranscriptTurn | null) => { places.hold(inserts, running); timeline.syncInserts(places.list()); };
  };

  it('places one that arrives mid-turn in the turn, and keeps it there when the host lets go of it', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      const running = turn([tool('before')]);
      timeline.syncActiveTurn(running);
      hold([insert('a')], running);
      timeline.syncActiveTurn(turn([tool('before'), tool('after')]));
      expect(shown(timeline)).toEqual([['running', 'before', 'a', 'after']]);
      hold([], running);
      expect(shown(timeline)).toEqual([['running', 'before', 'a', 'after']]);
    } finally { timeline.dispose(); }
  });

  it('draws one that arrives while nothing runs as a turn of its own, until the turn that takes it has it', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      hold([insert('a')], null);
      expect(shown(timeline)).toEqual([['pending:a:turn', 'a']]);
      // Taken: the host lets go of it before its turn shows it.
      hold([], null);
      expect(shown(timeline)).toEqual([['pending:a:turn', 'a']]);
      timeline.syncActiveTurn(turn([echo('native', envelope('a')), tool('work')]));
      expect(shown(timeline)).toEqual([['running', 'native', 'work']]);
    } finally { timeline.dispose(); }
  });

  it('keeps one first seen undelivered out of the running turn, and drops it when the host lets go of it', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      const running = turn([tool('before')]);
      timeline.syncActiveTurn(running);
      hold([{ ...insert('failed'), undelivered: true }], running);
      expect(shown(timeline)).toEqual([['pending:failed:turn', 'failed'], ['running', 'before']]);
      hold([], running);
      expect(shown(timeline)).toEqual([['running', 'before']]);
    } finally { timeline.dispose(); }
  });
});

// A harness that gets a message while it writes takes it as the prompt of a new turn in its record; its runtime goes on
// in the turn it was in. The host drew that stretch once, in the running turn.
describe('a record turn that is only more of a drawn turn', () => {
  const named = (id: string, items: TranscriptItem[]): TranscriptTurn => ({ id, seq: 1, initiator: 'user', startedAt: 1000, referenceId: 'source:p', items });
  const drawn = named('S:turn:1', [echo('p', 'write thirty lines'), says('answer', 'Half an '), echo('a', envelope('a')), says('answer~a', 'answer.'),
    echo('b', envelope('b')), tool('send'), says('done', 'sent')]);
  const first = named('rec-1', [echo('rec-p', 'write thirty lines'), says('rec-answer', 'Half an answer.')]);
  const next: TranscriptTurn = { id: 'rec-2', seq: 2, initiator: 'user', startedAt: 2000,
    items: [echo('rec-a', envelope('a')), echo('rec-b', envelope('b')), tool('send'), says('rec-done', 'sent')] };

  it('is recognised by the messages that open it, all of them drawn there below the opening one', () => {
    expect(continues(next, drawn)).toBe(true);
    // One of its opening messages was never drawn: it is a turn to draw.
    expect(continues({ ...next, items: [echo('rec-a', envelope('a')), echo('rec-c', envelope('c')), tool('send')] }, drawn)).toBe(false);
    // The opening message sent again is a turn of its own; so is a turn no message opens.
    expect(continues({ ...next, items: [echo('rec-p2', 'write thirty lines')] }, drawn)).toBe(false);
    expect(continues({ ...next, items: [tool('send')] }, drawn)).toBe(false);
  });

  it('steps aside with the copy while the turn runs, and is left out once the turn is journaled', () => {
    expect(withDrawnTurns([first, next], [{ turn: drawn, before: new Set() }]).map((one) => one.id)).toEqual(['S:turn:1']);
    expect(withJournalTurns([first, next], [], [drawn]).map((one) => one.id)).toEqual(['S:turn:1']);
    // The turn after it, opened by a message of its own, stays.
    const later: TranscriptTurn = { id: 'rec-3', seq: 3, initiator: 'user', startedAt: 3000, items: [echo('rec-q', 'and now?')] };
    expect(withJournalTurns([first, next, later], [], [drawn]).map((one) => one.id)).toEqual(['S:turn:1', 'rec-3']);
  });
});
