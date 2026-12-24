import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { foldJournal } from './journal-turns';

/** The merged turns alone, as a reader draws them. */
const merged = (record: readonly TranscriptTurn[], journal: readonly TranscriptTurn[]) => foldJournal(record, journal).map(({ turn }) => turn);

const prompt = (turn: string, text: string) => ({ kind: 'message' as const, id: `${turn}:message:u`, seq: 0, role: 'user' as const, text });
const reply = (turn: string, n: number, text: string) => ({ kind: 'message' as const, id: `${turn}:message:a${n}`, seq: n + 1, role: 'assistant' as const, text });
const turn = (id: string, items: TranscriptTurn['items'], extra: Partial<TranscriptTurn> = {}): TranscriptTurn =>
  ({ id, seq: 0, initiator: 'user', startedAt: 1_000, items, ...extra }) as TranscriptTurn;
const texts = (turns: readonly TranscriptTurn[]) => turns.map(one => one.items.map(item => item.kind === 'message' ? item.text : item.kind));

// The host journals each turn its runtime ended as it drew it; the agent's record of the same turn is read beside it,
// and its copy is never drawn.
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
      const shown = merged(record, [runtime]);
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
    expect(merged(record, [drawn])[0]!.items[1]).toEqual(call('S:turn:3:tool:call-1', 1, 'the whole output'));
  });

  it('keeps on that call the answer a person gave on its approval card, which the record does not have', () => {
    const call = (id: string, more: object = {}) => ({ kind: 'tool', id, seq: 1, toolCallId: 'call-1', title: 'ls', status: 'completed', ...more }) as unknown as TranscriptTurn['items'][number];
    const approval = { title: 'ls', about: 'command', answer: 'reject_once', note: 'wait' };
    const drawn = turn('S:turn:3', [prompt('S:turn:3', 'write'), call('S:turn:3:tool:call-1', { approval })], { outcome: { kind: 'done' } });
    const record = [turn('rec-3', [prompt('rec-3', 'write'), call('rec-3:tool:call-1', { outputText: 'the whole output' })])];
    expect(merged(record, [drawn])[0]!.items[1]).toEqual(call('S:turn:3:tool:call-1', { outputText: 'the whole output', approval }));
  });

  it('takes how the turn ended from the runtime, and why from the record when the runtime could not say', () => {
    // CodeBuddy's empty model stream as its record reads back (`turn_failed` with its sentence): detail and what it said.
    const sentence = 'Empty stream: upstream gateway sent only placeholder chunks without any model output (chunks=0, bytes=0, elapsed=0ms)';
    const recordFailed = { kind: 'error', reason: 'prompt_failed', detail: sentence, said: sentence } as const;
    const record = [turn('rec-3', [prompt('rec-3', 'write')], { outcome: recordFailed })];
    // The runtime failed it with only a generic code (CodeBuddy's `cancelled` that nobody asked for): the turn ends as the
    // parent build showed it, the record's account whole, so its row says the same words (parent = branch).
    const failed = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed' }, endedAt: 9_000 });
    expect(merged(record, [failed])[0]!.outcome).toEqual(recordFailed);
    // A record that says no more than the runtime: the runtime's.
    const bareRecord = [turn('rec-3', [prompt('rec-3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed' } })];
    expect(merged(bareRecord, [failed])[0]!.outcome).toEqual(failed.outcome);
    // A runtime error that names more than a code (a Gugu refusal) keeps its own account.
    const refused = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'prompt_failed', guguReason: 'membership-required' }, endedAt: 9_000 });
    expect(merged(record, [refused])[0]!.outcome).toEqual(refused.outcome);
    // The runtime's word stands over the record's, error or not (turn-identity C6).
    const cancelled = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'cancelled', reason: 'cancelled' }, endedAt: 9_000 });
    expect(merged(record, [cancelled])[0]!.outcome).toEqual(cancelled.outcome);
    const saidOwn = turn('S:turn:3', [prompt('S:turn:3', 'write')], { outcome: { kind: 'error', reason: 'process_closed', detail: 'exit code=1' }, endedAt: 9_000 });
    expect(merged(record, [saidOwn])[0]!.outcome).toEqual(saidOwn.outcome);
  });

  it('is the same object on every read', () => {
    const record = [turn('rec-3', [prompt('rec-3', 'write')])];
    expect(merged(record, [runtime])[0]).toBe(merged(record, [runtime])[0]);
  });
});

// The journal's turns are the timeline; the record's turns are drawn only where no journaled turn covers them.
describe('the record beside the journal', () => {
  const call = (id: string, toolCallId: string, outputText?: string) => ({ kind: 'tool', id, seq: 1, toolCallId, title: 'Bash', status: 'completed', ...(outputText ? { outputText } : {}) }) as unknown as TranscriptTurn['items'][number];
  const user = (id: string, text: string) => ({ kind: 'message' as const, id, seq: 0, role: 'user' as const, text });
  const says = (id: string, text: string) => ({ kind: 'message' as const, id, seq: 2, role: 'assistant' as const, text });
  const ids = (turns: readonly TranscriptTurn[]) => turns.map(one => one.id);

  it('a turn the record wrote as several is drawn once, as journaled, with each call as the record wrote it', () => {
    // As a harness writes a turn that took messages while it worked: the prompt and its call, then the messages as
    // the opening of a turn of its own, then (the background command ending) a third.
    const journaled = turn('J:2', [user('m-2', 'run it'), call('J:2:tool:c1', 'c1'), user('d-1', 'delivered one'), user('d-2', 'delivered two'), says('J:2:message:a1', 'done'), call('J:2:tool:c2', 'c2')],
      { startedAt: 2_000, endedAt: 2_900, outcome: { kind: 'done' } });
    const record = [
      turn('rec-a', [user('rec-a:message:n-2', 'run it'), call('rec-a:tool:c1', 'c1', 'whole output one')], { startedAt: 2_050 }),
      turn('rec-b', [user('rec-b:message:n-3', 'delivered one\ndelivered two'), says('rec-b:message:auto:1', 'done')], { startedAt: 2_400 }),
      turn('rec-c', [call('rec-c:tool:c2', 'c2', 'whole output two')], { startedAt: 2_950, initiator: 'agent' }),
    ];
    const shown = merged(record, [journaled]);
    expect(ids(shown)).toEqual(['J:2']);
    expect(shown[0]!.items.map(item => item.id)).toEqual(journaled.items.map(item => item.id));
    expect(shown[0]!.items.map(item => 'outputText' in item ? item.outputText : undefined).filter(Boolean)).toEqual(['whole output one', 'whole output two']);
  });

  it('the turns the journal does not cover are the record\'s, each by when it started', () => {
    const before = turn('rec-old', [user('rec-old:message:n-1', 'before Gugu kept turns')], { startedAt: 1_000 });
    const journaled = turn('J:2', [user('m-2', 'second')], { startedAt: 2_000, endedAt: 2_500, outcome: { kind: 'done' } });
    const copy = turn('rec-2', [user('rec-2:message:n-2', 'second')], { startedAt: 2_010 });
    const outside = turn('rec-cli', [user('rec-cli:message:n-3', 'typed in a terminal')], { startedAt: 3_000 });
    const later = turn('J:4', [user('m-4', 'fourth')], { startedAt: 4_000, endedAt: 4_500, outcome: { kind: 'done' } });
    expect(ids(merged([before, copy, outside], [journaled, later]))).toEqual(['rec-old', 'J:2', 'rec-cli', 'J:4']);
  });

  it('history a fork copied while a sent message waited for its agent is above that message', () => {
    // Sent at 2_000 and opened at 3_000, once the signed-in account was swapped: the fork re-stamped the history it copied.
    const journaled = turn('J:1', [user('m-1', 'go on')], { startedAt: 2_000, openedAt: 3_000, endedAt: 3_500, outcome: { kind: 'done' } });
    const copied = turn('rec-old', [user('rec-old:message:n-0', 'before the fork')], { startedAt: 2_900 });
    const record = turn('rec-1', [user('rec-1:message:n-1', 'go on')], { startedAt: 3_020 });
    expect(ids(merged([copied, record], [journaled]))).toEqual(['rec-old', 'J:1']);
  });

  it('the same words sent again after a failure are two journaled turns, each with its own record copy', () => {
    const failed = turn('J:1', [user('m-1', 'go'), call('J:1:tool:c1', 'c1')], { startedAt: 1_000, endedAt: 1_500, outcome: { kind: 'error', reason: 'process_closed' } });
    const retried = turn('J:2', [user('m-2', 'go'), call('J:2:tool:c2', 'c2')], { startedAt: 2_000, endedAt: 2_500, outcome: { kind: 'done' } });
    const record = [turn('rec-1', [user('rec-1:message:n-1', 'go'), call('rec-1:tool:c1', 'c1', 'first run')], { startedAt: 1_020 }),
      turn('rec-2', [user('rec-2:message:n-2', 'go'), call('rec-2:tool:c2', 'c2', 'second run')], { startedAt: 2_020 })];
    const shown = merged(record, [failed, retried]);
    expect(ids(shown)).toEqual(['J:1', 'J:2']);
    expect(shown.map(one => (one.items[1] as { outputText?: string }).outputText)).toEqual(['first run', 'second run']);
    expect(shown[0]!.outcome).toEqual(failed.outcome);
  });

  it('gives a journaled turn the point a revert steps back to, from the first record turn it covers', () => {
    const journaled = turn('J:1', [user('m-1', 'go')], { startedAt: 1_000, endedAt: 1_500, outcome: { kind: 'error', reason: 'process_closed' } });
    const record = [turn('rec-1', [{ ...user('rec-1:message:n-1', 'go'), revertAnchor: 'n-1' }], { startedAt: 1_020 })];
    expect((merged(record, [journaled])[0]!.items[0] as { revertAnchor?: string }).revertAnchor).toBe('n-1');
  });

  it('a record turn with no start that holds nothing the agent numbered in a journaled turn stays drawn', () => {
    const journaled = turn('J:1', [user('m-1', 'go')], { startedAt: 1_000, endedAt: 1_500, outcome: { kind: 'done' } });
    const record = [{ ...turn('rec-x', [user('rec-x:message:n-9', 'go')]), startedAt: undefined } as TranscriptTurn];
    expect(ids(merged(record, [journaled]))).toEqual(['rec-x', 'J:1']);
  });
});
