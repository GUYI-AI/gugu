import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource, TimelineInsert } from './contract';
import { InsertPlaces, drawnWith, placeInsert, withInserts } from './inserts';
import { foldJournal } from './journal-turns';
import { withDrawnTurns } from './runtime-turn';
import { createSessionTimeline } from './timeline';

const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
  messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content: 'hello' });
const insert = (id: string, text = envelope(id)): TimelineInsert => ({ id, text, sentAt: 4000, delivery: { state: 'receiving' as const } });
/** On its way to the agent: let go of, it was taken (`TimelineInsert.sending`). */
const sent = (id: string): TimelineInsert => ({ ...insert(id), sending: true });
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

  it('stands after the words written since an earlier insert, not after the harness copy of that insert', () => {
    const places = new InsertPlaces();
    places.hold([insert('a')], turn([says('answer', 'One. ')]));
    // The harness wrote its copy of `a` into the turn, and the answer went on, before `b` came.
    places.hold([insert('a'), insert('b')], turn([says('answer', 'One. Two. '), echo('a', envelope('a'))]));
    const list = places.list();
    const shown = withInserts(turn([says('answer', 'One. Two. Three.'), echo('a', envelope('a')), echo('b', envelope('b'))]),
      list.map((one) => one.place!), list.map((one) => one.insert));
    expect(shown.items.map((item) => (item.kind === 'message' && item.role === 'assistant' ? item.text : item.id))).toEqual(['One. ', 'a', 'Two. ', 'b', 'Three.']);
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

  it('withdraws only a host insert returned to waiting, preserving a provider echo', () => {
    const places = new InsertPlaces();
    const queued = insert('compact-probe-1', 'q599-compact-probe');
    const other = insert('other', queued.text);
    const running = turn([tool('compact')]);
    places.hold([queued, other], running);
    expect(ids(drawnWith(running, places.list()))).toContain(queued.id);
    places.hold([other], running, [queued.id]);
    expect(ids(drawnWith(running, places.list()))).toEqual(['compact', other.id]);
    const native = { ...echo('native', queued.text), _meta: { guguClientMessageId: queued.id } };
    expect(ids(drawnWith(turn([...running.items, native]), places.list()))).toEqual(['compact', other.id, 'native']);
  });

  it('leaves out, in a later turn, the harness copy of an insert drawn elsewhere', () => {
    expect(ids(withInserts(turn([echo('native', envelope('a')), tool('work')]), [], [insert('a')]))).toEqual(['work']);
  });
});

describe('the timeline draws the inserts its host holds', () => {
  const source: SessionRecordSource = { locator: { harness: 'codex', providerSessionId: 'record', roots: [] }, async start() {}, stop() {} };
  type Timeline = Awaited<ReturnType<typeof createSessionTimeline>>;
  const shown = async (timeline: Timeline) => (await timeline.getSnapshot()).turns.map((one) => [one.id, ...one.items.map((item) => item.id)]);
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
      hold([sent('a')], running);
      timeline.syncActiveTurn(turn([tool('before'), tool('after')]));
      expect((await shown(timeline))).toEqual([['running', 'before', 'a', 'after']]);
      hold([], running);
      expect((await shown(timeline))).toEqual([['running', 'before', 'a', 'after']]);
    } finally { timeline.dispose(); }
  });

  it('draws one that arrives while nothing runs as a turn of its own, until the turn that takes it has it', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      hold([sent('a')], null);
      expect((await shown(timeline))).toEqual([['pending:a:turn', 'a']]);
      // Taken: the host lets go of it before its turn shows it.
      hold([], null);
      expect((await shown(timeline))).toEqual([['pending:a:turn', 'a']]);
      timeline.syncActiveTurn(turn([echo('native', envelope('a')), tool('work')]));
      expect((await shown(timeline))).toEqual([['running', 'native', 'work']]);
    } finally { timeline.dispose(); }
  });

  // A opens the turn, B was sent with it while the session started, C once the turn ran and before the agent read B.
  // The host's places and the running turn reach a timeline by two channels: either comes first.
  it.each(['the turn', 'the places'])('keeps three sent one after another in that order, whether the agent has read the second or not (%s first)', async (first) => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const places = new InsertPlaces();
      const [a, b, c] = [{ ...sent('a'), sentAt: 4000 }, { ...sent('b'), sentAt: 4100 }, { ...sent('c'), sentAt: 4200 }];
      const of = (items: TranscriptItem[]) => ({ ...turn(items), startedAt: 4000 });
      const said = async () => (await shown(timeline)).flat().filter((id) => ['a', 'native-a', 'b', 'native-b', 'c', 'native-c', 'work', 'answer'].includes(id));
      places.hold([a, b], null);
      timeline.syncInserts(places.list());
      expect(await shown(timeline)).toEqual([['pending:a:turn', 'a'], ['pending:b:turn', 'b']]);
      const opened = of([echo('native-a', envelope('a'))]);
      const steps = [() => timeline.syncActiveTurn(opened), () => { expect(places.opened(opened)).toBe(true); timeline.syncInserts(places.list()); }];
      if (first === 'the places') steps.reverse();
      steps[0]!();
      if (first === 'the turn') expect(await shown(timeline)).toEqual([['running', 'native-a', 'b']]);
      else expect(await shown(timeline)).toEqual([['pending:a:turn', 'a'], ['pending:b:turn', 'b']]);
      steps[1]!();
      expect(await shown(timeline)).toEqual([['running', 'native-a', 'b']]);
      const working = of([echo('native-a', envelope('a')), tool('work')]);
      expect(places.opened(working)).toBe(false);
      timeline.syncActiveTurn(working);
      places.hold([b, c], opened);
      timeline.syncInserts(places.list());
      expect(await said()).toEqual(['native-a', 'b', 'c', 'work']);
      // The agent reads both, late in the turn: neither moves, nor is drawn a second time.
      const read = of([echo('native-a', envelope('a')), tool('work'), echo('native-b', envelope('b')), echo('native-c', envelope('c')), says('answer', 'done')]);
      places.hold([], read);
      timeline.syncInserts(places.list());
      timeline.syncActiveTurn(read);
      expect(await said()).toEqual(['native-a', 'b', 'c', 'work', 'answer']);
      // As the journal keeps it, and once the turn is over.
      expect(ids(drawnWith(read, places.list()))).toEqual(['native-a', 'b', 'c', 'work', 'answer']);
      places.ended(read);
      timeline.syncInserts(places.list());
      expect(await said()).toEqual(['native-a', 'b', 'c', 'work', 'answer']);
    } finally { timeline.dispose(); }
  });

  it('shows one that was opened over and then failed once, where it stands', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      const a = { ...sent('a'), sentAt: 4000 }, b = { ...sent('b'), sentAt: 4100 };
      hold([a, b], null);
      const running = { ...turn([echo('native-a', envelope('a'))]), startedAt: 4000 };
      timeline.syncActiveTurn(running);
      hold([{ ...b, sending: undefined, delivery: { state: 'failed', resendable: true, failure: 'no' } }], running);
      expect((await shown(timeline))).toEqual([['running', 'native-a', 'b']]);
    } finally { timeline.dispose(); }
  });

  it('drops one the host lets go of that was not on its way: nobody took it (a queued row is let go of only when discarded)', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      hold([insert('a')], null);
      expect((await shown(timeline))).toEqual([['pending:a:turn', 'a']]);
      hold([], null);
      expect((await shown(timeline))).toEqual([]);
    } finally { timeline.dispose(); }
  });

  it('keeps one first seen undelivered out of the running turn, and drops it when the host lets go of it', async () => {
    const timeline = await createSessionTimeline(source, { sessionId: 'session' });
    try {
      const hold = host(timeline);
      const running = turn([tool('before')]);
      timeline.syncActiveTurn(running);
      hold([{ ...insert('failed'), delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } }], running);
      expect((await shown(timeline))).toEqual([['pending:failed:turn', 'failed'], ['running', 'before']]);
      hold([], running);
      expect((await shown(timeline))).toEqual([['running', 'before']]);
    } finally { timeline.dispose(); }
  });

  describe('one that was not delivered, among the turns the journal has', () => {
    const ran = (id: string, startedAt: number): TranscriptTurn => ({ id, seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 500, outcome: { kind: 'done' },
      items: [echo(`${id}:asked`, id), says(`${id}:answered`, 'done')] });
    const journaling = async () => {
      let sink!: Parameters<SessionRecordSource['start']>[0];
      const journal = { locator: source.locator, async start(to: typeof sink) { sink = to; }, stop() {} } as SessionRecordSource;
      const timeline = await createSessionTimeline(source, { sessionId: 'session', journal });
      return { timeline, hold: host(timeline), wrote: (...turns: TranscriptTurn[]) => sink.onEntries(turns.map((one) =>
        ({ key: `gugu:${one.id}@${one.startedAt}`, at: one.endedAt!, committed: one })) as Parameters<typeof sink.onEntries>[0]) };
    };
    const order = async (timeline: Timeline) => (await timeline.getSnapshot()).turns.map((one) => one.id);
    const failed = { ...insert('failed'), delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } };

    it('keeps its place by when it was sent, and the turns after it stay', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        wrote(ran('first', 1000));
        hold([failed], null);
        expect((await order(timeline))).toEqual(['first', 'pending:failed:turn']);
        const running: TranscriptTurn = { ...ran('second', 5000), endedAt: undefined, outcome: undefined };
        timeline.syncActiveTurn(running);
        expect((await order(timeline))).toEqual(['first', 'pending:failed:turn', 'second']);
        timeline.syncActiveTurn(null);
        wrote(ran('second', 5000), ran('third', 6000));
        expect((await order(timeline))).toEqual(['first', 'pending:failed:turn', 'second', 'third']);
        // It takes the number of the turn it stands before: no turn moves for it.
        expect((await timeline.getSnapshot()).turns.map((one) => one.seq)).toEqual([0, 1, 1, 2]);
        const older = await timeline.getOlder({ beforeTurnId: 'second' });
        expect(older.turns.map((one) => one.id)).toEqual(['first', 'pending:failed:turn']);
        hold([], null);
        expect((await order(timeline))).toEqual(['first', 'second', 'third']);
      } finally { timeline.dispose(); }
    });

    it('goes last when it is sent again, and still takes no turn off the page', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        hold([failed], null);
        wrote(ran('second', 5000));
        hold([insert('failed')], null);
        expect((await order(timeline))).toEqual(['second', 'pending:failed:turn']);
      } finally { timeline.dispose(); }
    });

    it('counts only real user rows, and lets go of the last copy on revision', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        const one = ran('one', 1000), two = ran('two', 5000);
        const drew = (row: TranscriptTurn) => ({ ...row, items: [echo('saved', failed.text)] });
        hold([failed], null);
        const placeholder = 'pending:failed:turn';
        expect((await order(timeline))).toEqual([placeholder]);
        wrote(drew(one), drew(two));
        expect((await order(timeline))).toEqual(['one', 'two']);
        wrote(one);
        expect((await order(timeline))).toEqual(['one', 'two']);
        wrote(two);
        expect((await order(timeline))).toEqual(['one', placeholder, 'two']);
        wrote(drew(one));
        hold([], null);
        expect((await order(timeline))).toEqual(['one', 'two']);
      } finally { timeline.dispose(); }
    });

    it('a held turn hands a message to its journal line without showing the placeholder in between', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        const committed = { ...ran('saved', 5000), items: [echo('real', failed.text)] };
        hold([failed], null);
        timeline.syncActiveTurn({ ...committed, endedAt: undefined, outcome: undefined });
        const snapshots = [(await order(timeline))];
        const stop = timeline.subscribe(timeline.getCursor(), async () => snapshots.push((await order(timeline))));
        timeline.syncActiveTurn(null);
        snapshots.push((await order(timeline)));
        wrote(committed);
        stop();
        snapshots.push((await order(timeline)));
        for (const snapshot of snapshots) expect(snapshot).toEqual(['saved']);
        wrote(ran('saved', 5000));
        expect((await order(timeline))).toEqual(['pending:failed:turn', 'saved']);
      } finally { timeline.dispose(); }
    });

    it('rechecks revised identities with the same message and input ids', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        hold([failed], null);
        const changed = { ...failed, text: envelope('another') };
        const live = (text: string) => timeline.syncActiveTurn(turn([echo('same', text)]));
        live(failed.text);
        expect((await order(timeline))).toEqual(['running']);
        live(changed.text);
        expect((await order(timeline))).toContain('pending:failed:turn');
        hold([changed], null);
        expect((await order(timeline))).toEqual(['running']);
        live(failed.text);
        expect((await timeline.getSnapshot()).turns.find(row => row.id === 'pending:failed:turn')?.items[0]).toMatchObject({ text: changed.text });
        wrote({ ...ran('written', 500), items: [echo('saved', changed.text)] });
        expect((await order(timeline))).not.toContain('pending:failed:turn');
      } finally { timeline.dispose(); }
    });

    it('is not drawn where a turn has the message after all', async () => {
      const { timeline, hold, wrote } = await journaling();
      try {
        hold([failed], null);
        wrote({ ...ran('second', 5000), items: [echo('native', envelope('failed'))] });
        expect((await order(timeline))).toEqual(['second']);
      } finally { timeline.dispose(); }
    });
  });
});

// A harness that gets a message while it writes takes it as the prompt of a new turn in its record; its runtime goes on
// in the turn it was in. The host drew that stretch once, in the running turn; the record's turn began while it ran.
describe('a record turn that began while a drawn turn ran', () => {
  const drawn: TranscriptTurn = { id: 'S:turn:1', seq: 1, initiator: 'user', startedAt: 1000, endedAt: 2500, outcome: { kind: 'done' },
    items: [echo('p', 'write thirty lines'), says('answer', 'Half an '), echo('a', envelope('a')), says('answer~a', 'answer.'),
      echo('b', envelope('b')), tool('send'), says('done', 'sent')] };
  const first: TranscriptTurn = { id: 'rec-1', seq: 1, initiator: 'user', startedAt: 1010, items: [echo('rec-p', 'write thirty lines'), says('rec-answer', 'Half an answer.')] };
  // The two messages as the harness wrote them: one message, worded its own way. Nothing in it is read.
  const next: TranscriptTurn = { id: 'rec-2', seq: 2, initiator: 'user', startedAt: 2000,
    items: [echo('rec-ab', `${envelope('a')}\n\n${envelope('b')}`), says('rec-done', 'sent')] };

  it('steps aside while the turn runs, and is not drawn once the turn is journaled', () => {
    const running = { ...drawn, endedAt: undefined, outcome: undefined } as TranscriptTurn;
    expect(withDrawnTurns([first, next], [{ turn: running, before: new Set() }]).map((one) => one.id)).toEqual(['S:turn:1']);
    expect(foldJournal([first, next], [drawn]).map(({ turn }) => turn.id)).toEqual(['S:turn:1']);
    // The turn after it began once it had ended: a turn to draw.
    const later: TranscriptTurn = { id: 'rec-3', seq: 3, initiator: 'user', startedAt: 3000, items: [echo('rec-q', 'and now?')] };
    expect(foldJournal([first, next, later], [drawn]).map(({ turn }) => turn.id)).toEqual(['S:turn:1', 'rec-3']);
  });
});
