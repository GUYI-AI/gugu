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

  it('ends a turn the agent answered through a send that went out, when the model then came back empty', () => {
    const sent = { kind: 'mcp-tool-call', id: 'rec-3:send', seq: 1, toolCallId: 'send-1', server: 'gugu', tool: 'message_send', title: 'message_send',
      status: 'done', rawInput: JSON.stringify({ chat_id: 'c1', text: 'WH-ACK-2' }), outputText: 'replied (id=msg:8cd46df2-c573-43bc-a48a-e45f59d71ecb)' } as unknown as TranscriptTurn['items'][number];
    // In the owner's private chat the host puts the message in the session: no send row, still an answer.
    const toOwner = { ...sent, outputText: JSON.stringify({ status: 'sent', message_id: 'msg:89241bb6-ee6e-4a6e-aff1-e5d70109d7d5', session_id: 's1', delivery: 'owner-native' }) } as TranscriptTurn['items'][number];
    const empty = { kind: 'error', reason: 'prompt_failed', detail: 'Empty stream: upstream gateway sent only placeholder chunks without any model output', emptyResponse: true } as const;
    const cancelled = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'cancelled', reason: 'cancelled' }, endedAt: 9_000 });
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write'), sent], { outcome: empty })], [], [cancelled])[0]!.outcome).toEqual({ kind: 'done' });
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write'), toOwner], { outcome: empty })], [], [cancelled])[0]!.outcome).toEqual({ kind: 'done' });
    // The record alone says so too: after a restart no runtime journaled the turn.
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write'), sent], { outcome: empty })], [])[0]!.outcome).toEqual({ kind: 'done' });
    const alone = [turn('rec-3', [prompt('rec-3', 'write'), toOwner], { outcome: empty })];
    expect(withJournalTurns(alone, [])[0]).toBe(withJournalTurns(alone, [])[0]);
    // Without a send that went out, or with another error, the error is the turn's end.
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write')], { outcome: empty })], [], [cancelled])[0]!.outcome).toEqual(empty);
    const other = { kind: 'error', reason: 'prompt_failed', detail: '401 Invalid token' } as const;
    expect(withJournalTurns([turn('rec-3', [prompt('rec-3', 'write'), sent], { outcome: other })], [], [cancelled])[0]!.outcome).toEqual(other);
  });

  it('is the same object on every read', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write')])];
    expect(withJournalTurns(record, [], [runtime])[0]).toBe(withJournalTurns(record, [], [runtime])[0]);
  });
});
