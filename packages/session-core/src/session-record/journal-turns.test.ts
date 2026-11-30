import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { withJournalTurns } from './journal-turns';

const prompt = (turn: string, text: string) => ({ kind: 'message' as const, id: `${turn}:message:u`, seq: 0, role: 'user' as const, text });
const reply = (turn: string, n: number, text: string) => ({ kind: 'message' as const, id: `${turn}:message:a${n}`, seq: n + 1, role: 'assistant' as const, text });
const turn = (id: string, items: TranscriptTurn['items'], extra: Partial<TranscriptTurn> = {}): TranscriptTurn =>
  ({ id, seq: 0, initiator: 'user', startedAt: 1_000, items, ...extra }) as TranscriptTurn;
const texts = (turns: readonly TranscriptTurn[]) => turns.map(one => one.items.map(item => item.kind === 'message' ? item.text : item.kind));

// A turn that ended abnormally (the agent killed mid-reply, the app gone mid-reply) is journaled whole by the host, as
// `recorded`, and its record copy may hold only what the agent wrote before it died.
describe('a recorded turn that ended abnormally', () => {
  const runtime = turn('S:turn:3', [prompt('S:turn:3', 'write'), reply('S:turn:3', 0, 'the streamed half')],
    { outcome: { kind: 'error', reason: 'prompt_failed' }, endedAt: 9_000 });

  it('shows what the runtime streamed when the record holds only the prompt', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write')])];
    const [shown] = withJournalTurns(record, [], [runtime]);
    expect(shown!.id).toBe('rec-3');
    expect(texts([shown!])).toEqual([['write', 'the streamed half']]);
    expect(shown!.items[0]).toBe(record[0]!.items[0]);
    expect(shown!.outcome).toEqual(runtime.outcome);
  });

  it('shows the record when it holds as much or more (a cancel the agent wrote itself)', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write'), reply('rec-3', 0, 'the streamed half'), reply('rec-3', 1, 'and one more line')])];
    expect(texts(withJournalTurns(record, [], [runtime]))).toEqual([['write', 'the streamed half', 'and one more line']]);
    const same = [turn('rec-3', [prompt('rec-3', 'write'), reply('rec-3', 0, 'the streamed half, written')])];
    expect(texts(withJournalTurns(same, [], [runtime]))).toEqual([['write', 'the streamed half, written']]);
  });

  it('shows the runtime\'s side when the record wrote the same messages shorter', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write'), reply('rec-3', 0, 'the str')])];
    expect(texts(withJournalTurns(record, [], [runtime]))).toEqual([['write', 'the streamed half']]);
  });

  it('keeps an error the agent recorded over a runtime that saw the turn cancelled', () => {
    const failed = { kind: 'error', reason: 'prompt_failed', detail: 'Empty stream' } as const;
    const record = [turn('rec-3', [prompt('rec-3', 'write')], { outcome: failed })];
    const cancelled = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'cancelled', reason: 'cancelled' }, endedAt: 9_000 });
    expect(withJournalTurns(record, [], [cancelled])[0]!.outcome).toEqual(failed);
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write')])], [], [cancelled])[0]!.outcome).toEqual(cancelled.outcome);
  });

  it('is the same object on every read', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write')])];
    expect(withJournalTurns(record, [], [runtime])[0]).toBe(withJournalTurns(record, [], [runtime])[0]);
  });
});

// A turn the runtime ended as a plain finish, whose record wrote no end for it (Claude after `/compact`): the journal
// keeps its end and prompts, and the record's copy, named as the runtime named it, ends there (turn-identity C4).
describe('a recorded turn whose record wrote no end', () => {
  const name = 'source:7f6c';
  // As the journal source reads it back: under the line's own id, the turn's name kept.
  const ended = turn(`S:${name}@1000`, [prompt(`S:${name}`, '/compact')], { referenceId: name, outcome: { kind: 'done', reason: 'end_turn' }, endedAt: 9_000 });

  it('ends the record copy that carries its name, with the record\'s own items', () => {
    const record = [turn(`S:${name}`, [prompt(`S:${name}`, '/compact'), { kind: 'compaction', id: `S:${name}:compaction:1`, seq: 1 } as TranscriptTurn['items'][number]], { referenceId: name })];
    const shown = withJournalTurns(record, [], [ended]);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.outcome).toEqual({ kind: 'done', reason: 'end_turn' });
    expect(shown[0]!.endedAt).toBe(9_000);
    expect(shown[0]!.items).toBe(record[0]!.items);
  });

  it('is no other named turn\'s end', () => {
    const other = [turn('S:source:other', [prompt('S:source:other', '/compact')], { referenceId: 'source:other' })];
    const shown = withJournalTurns(other, [], [ended]);
    expect(shown.find((one) => one.referenceId === 'source:other')!.outcome).toBeUndefined();
  });
});
