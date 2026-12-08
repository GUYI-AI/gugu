import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { withJournalTurns } from './journal-turns';

const prompt = (turn: string, text: string) => ({ kind: 'message' as const, id: `${turn}:message:u`, seq: 0, role: 'user' as const, text });
const reply = (turn: string, n: number, text: string) => ({ kind: 'message' as const, id: `${turn}:message:a${n}`, seq: n + 1, role: 'assistant' as const, text });
const turn = (id: string, items: TranscriptTurn['items'], extra: Partial<TranscriptTurn> = {}): TranscriptTurn =>
  ({ id, seq: 0, initiator: 'user', startedAt: 1_000, items, ...extra }) as TranscriptTurn;
const texts = (turns: readonly TranscriptTurn[]) => turns.map(one => one.items.map(item => item.kind === 'message' ? item.text : item.kind));

// The host journals each turn its runtime ended as it drew it (`recorded`); the agent's record of the same turn is read
// beside it, and its copy is never drawn in the journal's place.
describe('a turn its host journaled as drawn', () => {
  const runtime = turn('S:turn:3', [prompt('S:turn:3', 'write'), reply('S:turn:3', 0, 'the streamed half')],
    { outcome: { kind: 'error', reason: 'prompt_failed' }, endedAt: 9_000 });

  it('is shown as drawn in the place of the record\'s copy, whether that holds less, more, or the same worded its own way', () => {
    const records = [
      [turn('rec-3', [prompt('rec-3', 'write')])],
      [turn('rec-3', [prompt('rec-3', 'write'), reply('rec-3', 0, 'the streamed half'), reply('rec-3', 1, 'and one more line')])],
      [turn('rec-3', [reply('rec-3', 0, 'the str'), prompt('rec-3', 'write')])],
    ];
    for (const record of records) {
      const shown = withJournalTurns(record, [], [runtime]);
      expect(shown).toHaveLength(1);
      expect(shown[0]!.id).toBe('S:turn:3');
      expect(shown[0]!.items.map(item => item.id)).toEqual(runtime.items.map(item => item.id));
      expect(texts(shown)).toEqual([['write', 'the streamed half']]);
      expect(shown[0]!.outcome).toEqual(runtime.outcome);
    }
  });

  it('takes a tool call as the record wrote it, under the id and place it was drawn with', () => {
    const call = (id: string, seq: number, outputText?: string) => ({ kind: 'tool', id, seq, toolCallId: 'call-1', title: 'Read', status: 'completed', ...(outputText ? { outputText } : {}) }) as unknown as TranscriptTurn['items'][number];
    const drawn = turn('S:turn:3', [prompt('S:turn:3', 'write'), call('S:turn:3:tool:call-1', 1)], { outcome: { kind: 'done' } });
    const record = [turn('rec-3', [prompt('rec-3', 'write'), call('rec-3:tool:call-1', 7, 'the whole output')])];
    expect(withJournalTurns(record, [], [drawn])[0]!.items[1]).toEqual(call('S:turn:3:tool:call-1', 1, 'the whole output'));
  });

  it('takes how the turn ended from the runtime, and why from the record when the runtime could not say', () => {
    // CodeBuddy's empty model stream as its record reads back (`turn_failed` with its sentence): detail and what it said.
    const sentence = 'Empty stream: upstream gateway sent only placeholder chunks without any model output (chunks=0, bytes=0, elapsed=0ms)';
    const recordFailed = { kind: 'error', reason: 'prompt_failed', detail: sentence, said: sentence } as const;
    const record = [turn('rec-3', [prompt('rec-3', 'write')], { outcome: recordFailed })];
    // The runtime failed it with only a generic code (CodeBuddy's `cancelled` that nobody asked for): the turn ends as the
    // parent build showed it, the record's account whole, so its row says the same words (parent = branch).
    const failed = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed' }, endedAt: 9_000 });
    expect(withJournalTurns(record, [], [failed])[0]!.outcome).toEqual(recordFailed);
    // A record that says no more than the runtime: the runtime's.
    const bareRecord = [turn('rec-3', [prompt('rec-3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed' } })];
    expect(withJournalTurns(bareRecord, [], [failed])[0]!.outcome).toEqual(failed.outcome);
    // A runtime error that names more than a code (a Gugu refusal) keeps its own account.
    const refused = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed', guguReason: 'membership-required' }, endedAt: 9_000 });
    expect(withJournalTurns(record, [], [refused])[0]!.outcome).toEqual(refused.outcome);
    // The runtime's word stands over the record's, error or not (turn-identity C6).
    const cancelled = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'cancelled', reason: 'cancelled' }, endedAt: 9_000 });
    expect(withJournalTurns(record, [], [cancelled])[0]!.outcome).toEqual(cancelled.outcome);
    const saidOwn = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'process_closed', detail: 'exit code=1' }, endedAt: 9_000 });
    expect(withJournalTurns(record, [], [saidOwn])[0]!.outcome).toEqual(saidOwn.outcome);
  });

  it('is the same object on every read', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write')])];
    expect(withJournalTurns(record, [], [runtime])[0]).toBe(withJournalTurns(record, [], [runtime])[0]);
  });
});

// A journaled turn (here a stop the record wrote no end for) finds the record's copy by the turn's name, not by the journal
// line's own id (`journalLineId`), and by no other named turn's (`@@@turn-identity`).
describe('a journaled end of a named turn', () => {
  const name = 'source:7f6c';
  // As the journal source reads it back: under the line's own id, the turn's name kept.
  const ended = turn(`S:${name}@1000`, [prompt(`S:${name}`, '/compact')], { referenceId: name, outcome: { kind: 'cancelled', reason: 'cancelled' }, endedAt: 9_000 });

  it('stands in the place of the record copy that carries its name', () => {
    const record = [turn(`S:${name}`, [prompt(`S:${name}`, '/compact'), { kind: 'compaction', id: `S:${name}:compaction:1`, seq: 1 } as TranscriptTurn['items'][number]], { referenceId: name })];
    const shown = withJournalTurns(record, [], [ended]);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.outcome).toEqual({ kind: 'cancelled', reason: 'cancelled' });
    expect(shown[0]!.endedAt).toBe(9_000);
    expect(shown[0]!.items).toEqual(ended.items);
  });

  it('is no other named turn\'s end', () => {
    const other = [turn('S:source:other', [prompt('S:source:other', '/compact')], { referenceId: 'source:other' })];
    const shown = withJournalTurns(other, [], [ended]);
    expect(shown.find((one) => one.referenceId === 'source:other')!.outcome).toBeUndefined();
  });
});
