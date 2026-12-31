import type { TranscriptTurn } from '@gugu/session-core/acp';
import { createFeedTimeline } from '@gugu/session-core/session-record';
import { describe, expect, it } from 'vitest';
import { FoldFeed } from './fold-feed';
import type { FeedPush } from './fold-protocol';

// A reader that was away (a phone) asks what came after its cursor. A turn that went to the store is not in memory any
// more: the timeline has to remember that it left, or the reader is never sent it. The fold runs in its own process, so
// a turn going to the store reaches the timeline as one push (the count, the tail and the turn that left together).

const T0 = Date.UTC(2026, 11, 14, 7, 0, 0);

function turn(n: number, ended: boolean): TranscriptTurn {
  const id = `S:source:ref-${n}`;
  const startedAt = T0 + n * 60_000;
  return {
    id, referenceId: `source:ref-${n}`, seq: n - 1, initiator: 'user', startedAt,
    ...(ended ? { endedAt: startedAt + 5_000, outcome: { kind: 'done', reason: 'end_turn' } } : {}),
    items: [
      { kind: 'message', id: `${id}:user`, seq: 0, role: 'user', text: `Q-${n}` },
      { kind: 'message', id: `${id}:message:msg-${n}`, seq: 1, role: 'assistant', text: `R-${n}` },
    ],
  } as TranscriptTurn;
}

async function open(readPage?: () => Promise<void>, onError: (error: unknown) => void = (error) => { throw error; }) {
  const stored: TranscriptTurn[] = [turn(1, true)];
  const push = (left: TranscriptTurn[] = []): FeedPush => ({
    feed: 1, change: left.length ? { left } : {}, epoch: 'fold', storedCount: stored.length, lostCount: 0, segmentEnds: [],
    order: [], turns: [], questions: [], recentActions: [], agents: [], awaiting: false, missing: [], partial: [],
  });
  const feed = new FoldFeed(1, push(), {
    post: () => {},
    call: async (_feed, call) => {
      if (!('turns' in call)) return undefined;
      await readPage?.();
      return stored.slice(call.turns.from, call.turns.to);
    },
    close: async () => {},
  });
  const timeline = createFeedTimeline(feed, { sessionId: 'S', onError });
  const store = (n: number) => { stored.push(turn(n, true)); feed.receive(push([turn(n, true)])); };
  return { timeline, store };
}

describe.each(['after', 'before'] as const)('turns that went to the store %s their runtime let go of them', (order) => {
  it('are all sent to a reader that was away, and none is said removed', async ({ onTestFinished }) => {
    const { timeline, store } = await open();
    onTestFinished(() => timeline.dispose());
    const away = timeline.getCursor();

    for (const n of [2, 3, 4]) {
      timeline.syncActiveTurn(turn(n, false));
      timeline.syncSettledTurn(turn(n, true));
      if (order === 'before') store(n);
      timeline.syncActiveTurn(null);
      if (order === 'after') store(n);
    }

    const sent = await timeline.getAfter(away);
    if (!sent.ok) throw new Error(`reset: ${sent.reset}`);
    expect(sent.batch.turns.map((one) => [one.id, one.seq])).toEqual(
      [['S:source:ref-2', 1], ['S:source:ref-3', 2], ['S:source:ref-4', 3]],
    );
    expect(sent.batch.removedTurnIds).toEqual([]);
  });
});

it.each(['page', 'error'])('only the reader still subscribed receives an in-flight reset (%s)', async (outcome) => {
  const reading = Promise.withResolvers<void>();
  const page = Promise.withResolvers<void>();
  const deliveries: string[] = [];
  const { timeline } = await open(() => {
    reading.resolve();
    return page.promise;
  }, (error) => deliveries.push((error as Error).message));

  try {
    const cursor = { epoch: 'previous', seq: 0 };
    const leave = timeline.subscribe(cursor, () => deliveries.push('left'));
    timeline.subscribe(cursor, () => deliveries.push('kept'));
    await reading.promise;
    leave();
    if (outcome === 'error') page.reject(new Error('read failed'));
    else page.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(deliveries).toEqual([outcome === 'error' ? 'read failed' : 'kept']);
  } finally {
    await timeline.dispose();
  }
});
