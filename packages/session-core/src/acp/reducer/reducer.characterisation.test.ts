import { describe, expect, test } from 'vitest';
import { initialState, reduce, type ParserState } from './reducer';
import type { NormalizedEvent } from './normalized-event';
import type { TranscriptTurnOutcome } from '../models/turns';

const deps = { sessionId: 'fixture-session' };

function apply(state: ParserState, event: NormalizedEvent, at: number): ParserState {
  return reduce(state, { kind: 'event', event, at }, deps);
}

function spawnChild(
  state: ParserState,
  id: string,
  at: number,
  background: boolean,
): ParserState {
  return apply(state, {
    kind: 'subagent',
    toolCallId: `launch-${id}`,
    subagentSessionId: id,
    title: id,
    rawInput: 'original task',
    status: 'in_progress',
    parentToolCallId: null,
    background,
  }, at);
}

describe('ACP reducer lifecycle boundaries', () => {

  const compactStatus = (state: ParserState) => state.transcript.committed[0]?.items.find(item => item.kind === 'compaction')?.status;

  test.each([
    ['cancelled', 'in_progress', 'failed'],
    ['done', 'in_progress', 'in_progress'],
    ['error', 'in_progress', 'in_progress'],
    ['cancelled', 'completed', 'completed'],
    ['cancelled', 'failed', 'failed'],
  ] as const)('settles compacting state for a %s turn with a %s item', (kind, status, expected) => {
    const opened = reduce(initialState(), { kind: 'user_boundary', at: 1 }, deps);
    const state = apply(opened, { kind: 'compaction', compactionId: 'compact', status }, 2);
    const ended = reduce(state, { kind: 'turn_end', at: 3, outcome: { kind } }, deps);

    expect(ended.transcript.active).toBeNull();
    expect(ended.transcript.committed[0]?.outcome).toEqual({ kind });
    expect(compactStatus(ended)).toBe(expected);
  });

  test('honors a late authoritative completion for a cancelled compaction', () => {
    const opened = reduce(initialState(), { kind: 'user_boundary', at: 1 }, deps);
    const state = apply(opened, { kind: 'compaction', compactionId: 'compact', status: 'in_progress' }, 2);
    const outcome = { kind: 'cancelled' } as const;
    const ended = reduce(state, { kind: 'turn_end', at: 3, outcome }, deps);
    const late = reduce(ended, {
      kind: 'tail', at: 4,
      event: { kind: 'compaction', compactionId: 'compact', status: 'completed', summary: 'authoritative summary' },
    }, deps);

    expect(late.transcript.active).toBeNull();
    expect(late.transcript.committed[0]).toMatchObject({
      id: ended.transcript.committed[0]?.id, endedAt: 3, outcome,
      items: [{ kind: 'compaction', compactionId: 'compact', status: 'completed', summary: 'authoritative summary' }],
    });
  });

  test('a later active turn does not take a committed compaction update or summary', () => {
    const opened = reduce(initialState(), { kind: 'user_boundary', at: 1 }, deps);
    const state = apply(opened, { kind: 'compaction', compactionId: 'first', status: 'in_progress' }, 2);
    const done = reduce(state, { kind: 'turn_end', outcome: { kind: 'done' }, at: 3 }, deps);
    const next = reduce(done, { kind: 'user_boundary', at: 4 }, deps);
    const running = apply(next, { kind: 'compaction', compactionId: 'second', status: 'in_progress' }, 5);
    const chunk = apply(running, { kind: 'compaction_summary_chunk', compactionId: 'first', text: 'partial' }, 6);
    expect(chunk.transcript.committed[0]!.items).toMatchObject([{ summary: 'partial' }]);
    const late = reduce(chunk, { kind: 'tail', at: 7, event: {
      kind: 'compaction', compactionId: 'first', status: 'completed', summary: 'final', recordId: 'record-line',
    } }, deps);
    const counted = apply(late, { kind: 'compaction', compactionId: 'first', postTokens: 42 }, 8);
    expect(counted.transcript.active).toBe(running.transcript.active);
    expect(counted.transcript.committed[0]).toMatchObject({
      endedAt: 3, outcome: { kind: 'done' }, items: [{ compactionId: 'record-line', summary: 'final', status: 'completed', postTokens: 42, completedAt: 7 }],
    });
  });

  // gugu-dev#2927: the row stays the entity's (its later updates find it by the entity id), while what the agent's record
  // knows it by is the line the adapter names: the journal and the record match on that.
  test('keeps a compaction on its row and takes the id of the record line its update names', () => {
    const opened = reduce(initialState(), { kind: 'user_boundary', at: 1 }, deps);
    const started = apply(opened, { kind: 'compaction', compactionId: 'status-uuid', status: 'in_progress' }, 2);
    const done = apply(started, { kind: 'compaction', compactionId: 'status-uuid', status: 'completed' }, 3);
    const named = apply(done, { kind: 'compaction', compactionId: 'status-uuid', recordId: 'boundary-uuid', status: 'completed' }, 4);
    const rows = (state: ParserState) => state.transcript.active?.items.filter(item => item.kind === 'compaction') ?? [];
    expect(rows(done)).toEqual([expect.objectContaining({ compactionId: 'status-uuid' })]);
    expect(rows(named)).toEqual([expect.objectContaining({ id: rows(done)[0]!.id, compactionId: 'boundary-uuid', status: 'completed' })]);
    // A later update that names no line leaves it named.
    const again = apply(named, { kind: 'compaction', compactionId: 'status-uuid', status: 'completed', summary: 'later' }, 5);
    expect(rows(again)).toEqual([expect.objectContaining({ id: rows(done)[0]!.id, compactionId: 'boundary-uuid', summary: 'later' })]);
    // A first update that already names it opens the row under the entity id, named.
    const direct = apply(opened, { kind: 'compaction', compactionId: 'status-2', recordId: 'boundary-2', status: 'completed' }, 2);
    expect(rows(direct)).toEqual([expect.objectContaining({ id: expect.stringContaining(':compaction:status-2'), compactionId: 'boundary-2' })]);
  });

  test('trusts the newer provider selection over an early mode update and ignores an unrelated stable list', () => {
    const pending = apply(initialState(), { kind: 'mode_selected', modeId: 'review' }, 1);
    expect(pending.config.modeOptions).toBeNull();

    const configured = apply(pending, {
      kind: 'config',
      options: [{
        id: 'provider-mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }, { value: 'review', name: 'Review' }],
      }],
    }, 2);
    expect(configured.config.modeOptions).toEqual({
      configId: 'provider-mode',
      selected: 'default',
      available: [{ id: 'default', name: 'Default' }, { id: 'review', name: 'Review' }],
    });

    const fallback = apply(configured, {
      kind: 'modes_state',
      currentModeId: 'other',
      availableModes: [{ id: 'other', name: 'Other' }],
    }, 3);
    expect(fallback).toBe(configured);
  });

  test.each(['default', null])('does not carry an unconfirmed choice over a stable list selecting %s', currentModeId => {
    const early = apply(initialState(), { kind: 'mode_selected', modeId: 'review' }, 1);
    const listed = apply(early, {
      kind: 'modes_state', currentModeId,
      availableModes: [{ id: 'default', name: 'Default' }, { id: 'review', name: 'Review' }],
    }, 2);
    expect(listed.config.modeOptions?.selected).toBe(currentModeId);
    expect(apply(listed, { kind: 'mode_selected', modeId: 'review' }, 3).config.modeOptions?.selected).toBe('review');
  });

  test('marks only unfinished background children as lost when replay ends', () => {
    const replay = reduce(initialState(), { kind: 'replay_start', at: 10 }, deps);
    const background = spawnChild(replay, 'background-child', 11, true);
    const foreground = spawnChild(background, 'foreground-child', 12, false);
    const done = reduce(foreground, { kind: 'replay_end', at: 13 }, deps);

    expect(done.replaying).toBe(false);
    expect(done.agents).toMatchObject([
      { subagentSessionId: 'background-child', status: 'lost' },
      { subagentSessionId: 'foreground-child', status: 'running' },
    ]);
    expect(done.transcript.active).toBeNull();
    expect(done.transcript.committed).toHaveLength(1);
    expect(done.transcript.committed[0]?.startedAt).toBeUndefined();
  });

  test('folds a late assistant message into the committed turn without replacing its outcome or timestamp', () => {
    const initial = apply(initialState(), {
      kind: 'message', role: 'assistant', messageId: 'reply', text: 'first part',
    }, 20);
    const outcome: TranscriptTurnOutcome = { kind: 'cancelled' };
    const closed = reduce(initial, { kind: 'turn_end', at: 30, outcome }, deps);
    const previous = closed.transcript.committed[0];

    const late = reduce(closed, {
      kind: 'tail',
      at: 40,
      event: { kind: 'message', role: 'assistant', messageId: 'reply', contentMode: 'append', text: ' and tail' },
    }, deps);
    expect(late.transcript.active).toBeNull();
    expect(late.transcript.committed).toHaveLength(1);
    expect(late.transcript.committed[0]).toMatchObject({
      id: previous.id,
      startedAt: previous.startedAt,
      endedAt: previous.endedAt,
      outcome,
      items: [{ kind: 'message', role: 'assistant', text: 'first part and tail' }],
    });
  });

  test('names a shell call by the command it ran, even when only a later update carries it', () => {
    const opened = apply(reduce(initialState(), { kind: 'user_boundary', at: 1 }, deps), {
      kind: 'tool_call', toolCallId: 'bash', title: 'Bash', toolKind: 'execute', status: 'in_progress',
      parentToolCallId: null, locations: [], rawInput: '{}',
    }, 2);
    const updated = apply(opened, {
      kind: 'tool_update', toolCallId: 'bash', rawInput: '{"command":"cat no-such-file.txt","description":"Read the file"}',
    }, 3);
    expect(updated.transcript.active?.items).toMatchObject([
      { kind: 'execute-tool-call', toolCallId: 'bash', title: 'Bash', command: 'cat no-such-file.txt' },
    ]);
  });

  test('appends child input to the launching tool in the committed turn while another turn is active', () => {
    const launch = spawnChild(initialState(), 'child', 10, true);
    const closed = reduce(launch, { kind: 'turn_end', at: 15 }, deps);
    const other = reduce(closed, { kind: 'user_boundary', at: 20 }, deps);
    const updated = apply(other, {
      kind: 'subagent_stream',
      subagentSessionId: 'child',
      event: { kind: 'message', role: 'user', messageId: 'child-input', contentMode: 'append', text: ' follow-up' },
    }, 21);

    expect(updated.transcript.active).toBe(other.transcript.active);
    expect(updated.transcript.committed[0]?.items).toMatchObject([
      { kind: 'spawn-subagent-tool-call', toolCallId: 'launch-child', rawInput: 'original task follow-up' },
    ]);
  });
});
