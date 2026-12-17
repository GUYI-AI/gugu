import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { matchesDeliveryIdentity } from '@gugu/core/local/agent/deliveryIdentity';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource, TimelineInsert } from './contract';
import { InsertPlaces } from './inserts';
import { createSessionTimeline } from './timeline';

/*
 * From the moment the host has a message until the turn that took it shows it, every snapshot the timeline publishes
 * holds that message exactly once: as the host's insert, or as its echo in a turn. Driven as session-inserts.ts drives
 * it: the host holds what its life view holds against the turn that runs, and is told when a turn ends.
 */
const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
  messageId: `msg:${id}`, at: '2026-12-17 16:00 UTC+8', content: 'hello' });
const insert = (id: string): TimelineInsert => ({ id, text: envelope(id), sentAt: 4000, delivery: { state: 'receiving' as const }, sending: true });
const tool = (id: string): TranscriptItem => ({ kind: 'execute-tool-call', id, seq: 1, toolCallId: id, title: id, status: 'done' });
// The runtime's own copy of a message it submitted: named by the message id (`createSubmittedPromptMessage`).
const submitted = (id: string): TranscriptItem => ({ kind: 'message', id: `native-${id}`, seq: 0, role: 'user', text: envelope(id),
  _meta: { guguClientMessageId: id } });
const turn = (id: string, items: TranscriptItem[], ended = false): TranscriptTurn => ({ id, seq: 1, initiator: 'user', startedAt: 1000, items,
  ...(ended ? { endedAt: 2000, outcome: { kind: 'done' as const } } : {}) });

describe('a message the host has is shown exactly once until its turn shows it', () => {
  const source: SessionRecordSource = { locator: { harness: 'codex', providerSessionId: 'record', roots: [] }, async start() {}, stop() {} };
  type Timeline = Awaited<ReturnType<typeof createSessionTimeline>>;
  const times = async (timeline: Timeline, input: TimelineInsert) => (await timeline.getSnapshot()).turns
    .flatMap((one) => one.items).filter((item) => item.kind === 'message' && item.role === 'user'
      && (item.id === input.id || matchesDeliveryIdentity(input, { id: item.id, text: item.text,
        clientMessageId: typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : null }))).length;
  const host = (timeline: Timeline) => {
    const places = new InsertPlaces();
    return {
      hold: (inserts: TimelineInsert[], running: TranscriptTurn | null) => { places.hold(inserts, running); timeline.syncInserts(places.list()); },
      ended: (turn: TranscriptTurn) => { places.ended(turn); timeline.syncInserts(places.list()); },
    };
  };

  it('arrives while nothing runs, is taken, and its turn runs and ends', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const a = insert('a');
      const { hold, ended } = host(timeline);
      hold([a], null);
      expect(await times(timeline, a)).toBe(1);
      hold([], null);
      expect(await times(timeline, a)).toBe(1);
      const running = turn('t1', [submitted('a'), tool('work')]);
      timeline.syncActiveTurn(running);
      expect(await times(timeline, a)).toBe(1);
      // The runtime says the turn ended before the record has it.
      const done = turn('t1', [submitted('a'), tool('work')], true);
      timeline.syncActiveTurn(done);
      ended(done);
      expect(await times(timeline, a)).toBe(1);
      timeline.syncActiveTurn(null);
      expect(await times(timeline, a)).toBe(1);
    } finally { timeline.dispose(); }
  });

  it('is taken while nothing runs, and an earlier turn is told ended before the turn that takes it starts', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const a = insert('a');
      const { hold, ended } = host(timeline);
      hold([a], null);
      hold([], null);
      expect(await times(timeline, a)).toBe(1);
      // A late end of a turn before it (a background command that ends, a tail committed again): not the turn that took it.
      ended(turn('t0', [tool('earlier')], true));
      expect(await times(timeline, a)).toBe(1);
      timeline.syncActiveTurn(turn('t1', [submitted('a')]));
      expect(await times(timeline, a)).toBe(1);
    } finally { timeline.dispose(); }
  });

  it('arrives mid-turn, is taken, and the turn ends', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const a = insert('a');
      const { hold, ended } = host(timeline);
      const running = turn('t0', [tool('before')]);
      timeline.syncActiveTurn(running);
      hold([a], running);
      expect(await times(timeline, a)).toBe(1);
      hold([], running);
      expect(await times(timeline, a)).toBe(1);
      timeline.syncActiveTurn(turn('t0', [tool('before'), submitted('a'), tool('after')]));
      expect(await times(timeline, a)).toBe(1);
      const done = turn('t0', [tool('before'), submitted('a'), tool('after')], true);
      timeline.syncActiveTurn(done);
      ended(done);
      expect(await times(timeline, a)).toBe(1);
    } finally { timeline.dispose(); }
  });
});
