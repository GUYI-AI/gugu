import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { coveredBy, endedTurnIds, withDrawnTurns } from './runtime-turn';

const withRuntimeTurn = (turns: readonly TranscriptTurn[], runtime: TranscriptTurn | null, before: ReadonlySet<string> = new Set()) =>
  withDrawnTurns(turns, runtime ? [{ turn: runtime, before }] : []);

const turn = (id: string, prompt: string, extra: { ended?: boolean; tool?: string; message?: string } = {}): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', ...(extra.ended === false ? {} : { outcome: { kind: 'done' as const } }),
  items: [
    { kind: 'message', id: `${id}:message:u-${id}`, seq: 0, role: 'user', text: prompt },
    ...(extra.message ? [{ kind: 'message' as const, id: `${id}:message:${extra.message}`, seq: 1, role: 'assistant' as const, text: 'reply' }] : []),
    ...(extra.tool ? [{ kind: 'tool' as const, id: `${id}:tool:${extra.tool}`, seq: 2, toolCallId: extra.tool, title: 'Read', status: 'completed' as const }] : []),
  ],
} as TranscriptTurn);

describe('which turns a turn covers', () => {
  const at = (one: TranscriptTurn, startedAt: number, endedAt?: number): TranscriptTurn => ({ ...one, startedAt, ...(endedAt !== undefined ? { endedAt } : {}) });
  it('the one that goes by its id, and one holding a tool call or a message the agent numbered in it', () => {
    const live = turn('S:turn:2', 'continue', { ended: false, tool: 'call-1', message: 'msg_1' });
    expect(coveredBy(live)(turn('S:turn:2', 'worded its own way'))).toBe(true);
    expect(coveredBy(live)(turn('rec-2', 'x', { tool: 'call-1' }))).toBe(true);
    expect(coveredBy(live)(turn('rec-2', 'x', { message: 'msg_1' }))).toBe(true);
    expect(coveredBy(live)(turn('rec-2', 'x', { tool: 'call-9', message: 'msg_9' }))).toBe(false);
  });
  it('words say nothing: a turn that only opens with the same words is another turn', () => {
    expect(coveredBy(turn('S:turn:2', 'continue', { ended: false }))(turn('rec-2', 'continue'))).toBe(false);
  });
  it('one that began while it ran, whatever it holds; not one that began before it or after it ended', () => {
    const ran = at(turn('S:turn:2', 'continue'), 20_000, 30_000);
    expect(coveredBy(ran)(at(turn('rec-2', 'a message sent into it'), 25_000))).toBe(true);
    expect(coveredBy(ran)(at(turn('rec-1', 'continue'), 19_999))).toBe(false);
    expect(coveredBy(ran)(at(turn('rec-3', 'continue'), 30_001))).toBe(false);
    // Still running: everything that begins from its start on.
    expect(coveredBy(at(turn('S:turn:2', 'continue', { ended: false }), 20_000))(at(turn('rec-3', 'later'), 90_000))).toBe(true);
    // A turn its prompt opened starts by its sender's clock, here 7 s ahead of the device: the device's own clock tells.
    const sentAhead = { ...at(turn('S:turn:5', 'continue'), 27_000, 30_000), openedAt: 20_000 } as TranscriptTurn;
    expect(coveredBy(sentAhead)(at(turn('rec-5', 'continue'), 20_300))).toBe(true);
    // One its runtime let go of without an end ran until then, by the same clock: what begins later is not its.
    const letGo = at(turn('S:turn:6', 'continue', { ended: false }), 20_000);
    expect(coveredBy(letGo, 21_000)(at(turn('rec-6', 'a message sent into it'), 20_500))).toBe(true);
    expect(coveredBy(letGo, 21_000)(at(turn('rec-7', 'later'), 90_000))).toBe(false);
    // A turn with no start is told by ids alone.
    expect(coveredBy(ran)(turn('rec-4', 'no start'))).toBe(false);
  });
  it('the end of a background command names a call of the turn that started it, not of the turn it ended in', () => {
    const done = (id: string): TranscriptTurn => ({ id, seq: 0, initiator: 'agent', outcome: { kind: 'done' },
      items: [{ kind: 'background-command-done-tool-call', id: `${id}:command-done:call-1`, seq: 0, toolCallId: 'call-1', title: 'sleep', status: 'completed' }] } as unknown as TranscriptTurn);
    expect(coveredBy(done('S:turn:3'))(turn('rec-1', 'start it', { tool: 'call-1' }))).toBe(false);
  });
  it('the same words sent again are two turns: the first began before the second', () => {
    const live = at(turn('S:source:b', 'continue', { ended: false }), 20_000);
    const first = at(turn('S:source:a', 'continue'), 5_000);
    const second = at(turn('S:source:b', 'continue', { ended: false }), 20_400);
    expect(withRuntimeTurn([first, second], live).map((t) => t.id)).toEqual(['S:source:a', 'S:source:b']);
    expect(withRuntimeTurn([first, second], live).at(-1)).toBe(live);
  });
});

describe('a turn that only compacts', () => {
  // A `/compact` turn: the person's line is the host's own (unrecorded), the agent numbered only its compaction.
  const compaction = (id: string, compactionId: string, extra: Partial<TranscriptTurn> = {}): TranscriptTurn => ({
    id, seq: 0, initiator: 'user', ...extra,
    items: [{ kind: 'compaction', id: `${id}:compaction:${compactionId}`, seq: 0, compactionId, status: 'completed', summary: '', startedAt: 0 }],
  } as TranscriptTurn);
  it('covers the record turn that holds the same compaction, and not one holding another', () => {
    const live = { ...compaction('S:turn:1', 'cmp_1'), outcome: undefined } as TranscriptTurn;
    expect(coveredBy(live)(compaction('rec-2', 'cmp_1', { outcome: { kind: 'done' } }))).toBe(true);
    expect(coveredBy(live)(compaction('rec-3', 'cmp_2', { outcome: { kind: 'done' } }))).toBe(false);
  });
});

describe('the turns its runtime ended and the one that runs', () => {
  const none = new Set<string>();
  it('are drawn oldest first, each in place of its copies', () => {
    const first = turn('S:turn:1', 'first', { tool: 'call-1' });
    const running = turn('S:turn:2', 'second', { ended: false });
    const record = [turn('rec-0', 'zero'), turn('rec-1', 'first', { ended: false, tool: 'call-1' }), turn('S:turn:2', 'second', { ended: false })];
    expect(withDrawnTurns(record, [{ turn: first, before: none }, { turn: running, before: none }]).map((t) => t.id)).toEqual(['rec-0', 'S:turn:1', 'S:turn:2']);
  });
});

describe('the runtime turn in progress replaces the record copy of it', () => {
  const older = turn('rec-1', 'first', { tool: 'call-1' });
  it('shows the record as it is when no turn is in progress', () => {
    expect(withRuntimeTurn([older], null)).toEqual([older]);
  });
  it('replaces the open turn at the tail of the record that is this turn, and not an open turn that is another one', () => {
    const live = turn('S:turn:1', 'second', { ended: false });
    expect(withRuntimeTurn([older, turn('S:turn:1', 'second', { ended: false })], live).map((t) => t.id)).toEqual(['rec-1', 'S:turn:1']);
    expect(withRuntimeTurn([older, turn('rec-2', 'before', { ended: false })], live).map((t) => t.id)).toEqual(['rec-1', 'rec-2', 'S:turn:1']);
  });
  it('replaces an ended record turn that shares a tool call or a message id', () => {
    const live = turn('S:turn:1', 'reworded by the harness', { ended: false, tool: 'call-2' });
    expect(withRuntimeTurn([older, turn('rec-2', 'second', { tool: 'call-2' })], live).map((t) => t.id)).toEqual(['rec-1', 'S:turn:1']);
    const byMessage = turn('S:turn:1', 'x', { ended: false, message: 'msg_9' });
    expect(withRuntimeTurn([older, turn('rec-2', 'y', { message: 'msg_9' })], byMessage).map((t) => t.id)).toEqual(['rec-1', 'S:turn:1']);
  });
  it('keeps an ended record turn that only opens with the same words: words are not a name', () => {
    const live = turn('S:turn:1', 'fix  the\nbug', { ended: false, tool: 'exec-1' });
    expect(withRuntimeTurn([older, turn('rec-2', 'fix the bug', { tool: 'call_1' })], live).map((t) => t.id)).toEqual(['rec-1', 'rec-2', 'S:turn:1']);
  });
  it('keeps a turn that had ended when this one started, though it opens with the same words', () => {
    const again = turn('rec-2', 'same words');
    const live = turn('S:turn:3', 'same words', { ended: false });
    expect(withRuntimeTurn([older, again], live, endedTurnIds([older, again])).map((t) => t.id)).toEqual(['rec-1', 'rec-2', 'S:turn:3']);
    // Its own copy, written once it had started, still steps aside.
    expect(withRuntimeTurn([older, again, turn('S:turn:3', 'same words')], live, endedTurnIds([older, again])).map((t) => t.id)).toEqual(['rec-1', 'rec-2', 'S:turn:3']);
  });
  it('keeps an ended turn that is not this one, and everything before it', () => {
    const live = turn('S:turn:2', 'third', { ended: false, tool: 'call-1' });
    const records = [older, turn('rec-2', 'second', { tool: 'call-x' })];
    expect(withRuntimeTurn(records, live).map((t) => t.id)).toEqual(['rec-1', 'rec-2', 'S:turn:2']);
  });
});

describe('a timeline shows the runtime turn in progress', () => {
  it('in its snapshot and in the batch a subscriber gets, and after it ends until the journal holds it', async () => {
    const { mkdtemp, mkdir, readFile, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createSessionRecordSource, createSessionTimeline } = await import('./index');
    const text = await readFile(new URL('./__fixtures__/claude-session.jsonl', import.meta.url), 'utf8');
    const id = text.split('\n').map((line) => { try { return (JSON.parse(line) as { sessionId?: string }).sessionId; } catch { return undefined; } }).find(Boolean)!;
    const root = await mkdtemp(join(tmpdir(), 'runtime-turn-'));
    try {
      await mkdir(join(root, 'project'), { recursive: true });
      await writeFile(join(root, 'project', `${id}.jsonl`), text);
      const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'claude', providerSessionId: id, roots: [root] }), { sessionId: 'S' });
      try {
        const recorded = timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id);
        const cursor = timeline.getSnapshot().cursor;
        timeline.syncActiveTurn(turn('S:turn:9', 'a prompt the record has not seen yet', { ended: false }));
        expect(timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id)).toEqual([...recorded, 'S:turn:9']);
        const after = timeline.getAfter(cursor);
        expect(after.ok && after.batch.turns.map((t) => t.id)).toEqual(['S:turn:9']);
        const next = timeline.getSnapshot().cursor;
        // Ended by its runtime and not in the journal: it stays, however far the record was read.
        timeline.syncActiveTurn(null);
        await timeline.catchUp();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id)).toEqual([...recorded, 'S:turn:9']);
        const kept = timeline.getAfter(next);
        expect(kept.ok && kept.batch.removedTurnIds).toEqual([]);
        // The next prompt is refused by the agent: the runtime takes the turn back, and says so before it stops
        // reporting it. It never ended, so it is not kept, and nothing recorded later is taken for its.
        timeline.syncActiveTurn(turn('S:turn:10', 'refused', { ended: false }));
        timeline.turnWithdrawn('S:turn:10');
        timeline.syncActiveTurn(null);
        expect(timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id)).toEqual([...recorded, 'S:turn:9']);
        // Told after the runtime stopped reporting it: it goes then.
        const before = timeline.getSnapshot().cursor;
        timeline.syncActiveTurn(turn('S:turn:11', 'refused again', { ended: false }));
        timeline.syncActiveTurn(null);
        expect(timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id)).toEqual([...recorded, 'S:turn:9', 'S:turn:11']);
        timeline.turnWithdrawn('S:turn:11');
        expect(timeline.getSnapshot({ limit: 100 }).turns.map((t) => t.id)).toEqual([...recorded, 'S:turn:9']);
        const gone = timeline.getAfter(before);
        expect(gone.ok && gone.batch.removedTurnIds).toEqual(['S:turn:11']);
      } finally { timeline.dispose(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
