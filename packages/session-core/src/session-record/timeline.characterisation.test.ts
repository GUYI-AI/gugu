import { afterEach, expect, it, vi } from 'vitest';
import type { TerminalState } from '../acp/models/terminals';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { PendingRequest, SessionRecordSource, SessionTimeline, TimelineBatch } from './contract';
import type { SessionLiveReply } from './live-reply';
import { createSessionTimeline } from './timeline';
import { TurnFold } from './turn-fold';

const opened: SessionTimeline[] = [];

async function open() {
  const source: SessionRecordSource = {
    locator: { harness: 'codex', providerSessionId: 'record', roots: [] },
    async start() {},
    stop() {},
  };
  const timeline = await createSessionTimeline(source, { sessionId: 'session', now: () => 97 });
  opened.push(timeline);
  return timeline;
}

function updates(timeline: SessionTimeline): TimelineBatch[] {
  const batches: TimelineBatch[] = [];
  timeline.subscribe(timeline.getCursor(), result => {
    if (!result.ok) throw new Error('Unexpected epoch reset');
    batches.push(result.batch);
  }, { terminalPatch: true });
  return batches;
}

afterEach(() => {
  for (const timeline of opened.splice(0)) timeline.dispose();
  vi.useRealTimers();
});

it('advances the cursor for changed transcript items and order, keeping equal items out of deltas', async () => {
  const timeline = await open();
  const output = updates(timeline);
  const turn: TranscriptTurn = {
    id: 'turn',
    seq: 1,
    initiator: 'user',
    items: [
      { kind: 'message', id: 'ask', seq: 1, role: 'user', text: 'Question' },
      { kind: 'message', id: 'answer', seq: 2, role: 'assistant', text: 'Answer' },
    ],
  };
  timeline.syncActiveTurn(turn);
  const first = timeline.getCursor();
  expect(output).toHaveLength(1);
  expect(output[0]!.turns[0]).toMatchObject({ itemIds: ['ask', 'answer'], items: turn.items });

  timeline.syncActiveTurn(structuredClone(turn));
  expect(timeline.getCursor()).toEqual(first);
  expect(output).toHaveLength(1);

  const changed = { ...turn.items[1]!, text: 'Longer answer' };
  const edited = { ...turn, items: [turn.items[0]!, changed] };
  timeline.syncActiveTurn(edited);
  expect(output).toHaveLength(2);
  expect(output[1]!.from).toBe(first.seq);
  expect(output[1]!.turns[0]).toMatchObject({ itemIds: ['ask', 'answer'], items: [changed] });

  timeline.syncActiveTurn({ ...edited, items: [...edited.items].reverse() });
  expect(output).toHaveLength(3);
  expect(output[2]!.turns[0]).toMatchObject({ itemIds: ['answer', 'ask'], items: [] });
});

it('publishes an agent question once, cancels it when missing and preserves its terminal state', async () => {
  const timeline = await open();
  const output = updates(timeline);
  const question: PendingRequest = {
    itemId: 'question',
    kind: 'question',
    title: 'Choose a label',
    detail: 'Pick a short name',
    subject: null,
    options: [],
    questions: [],
    askedAt: 10,
    skippable: true,
    canDiscuss: true,
    origin: { source: 'agent-question', payload: { fixture: true } },
  };
  timeline.syncPendingRequests([question]);
  expect(output).toHaveLength(1);
  expect(output[0]!.settlements[0]).toMatchObject({
    itemId: question.itemId,
    title: question.title,
    detail: question.detail,
    subject: null,
    state: 'pending',
    host: { kind: 'agent-question', payload: { fixture: true } },
    questions: [],
    askedAt: 10,
    skippable: true,
    canDiscuss: true,
  });
  timeline.syncPendingRequests([structuredClone(question)]);
  expect(output).toHaveLength(1);

  timeline.syncPendingRequests([]);
  expect(output).toHaveLength(2);
  expect(output[1]!.settlements[0]).toMatchObject({ itemId: question.itemId, state: 'cancelled', resolvedAt: 97 });
  timeline.syncPendingRequests([question]);
  expect(output).toHaveLength(2);
  expect((await timeline.getSnapshot()).settlements[0]?.state).toBe('cancelled');
});

it('coalesces text for the same live reply and publishes a phase change immediately', async () => {
  vi.useFakeTimers();
  const timeline = await open();
  const output = updates(timeline);
  const thinking = (text: string): SessionLiveReply => ({
    sourceMessageId: 'incoming',
    activity: { phase: 'thinking', id: 'thought', startedAt: 2, text },
  });
  timeline.syncLiveReply(thinking('one'));
  expect(output.map(batch => batch.liveReply)).toEqual([thinking('one')]);

  timeline.syncLiveReply(thinking('two'));
  timeline.syncLiveReply(thinking('three'));
  await vi.advanceTimersByTimeAsync(99);
  expect(output).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(output.map(batch => batch.liveReply)).toEqual([thinking('one'), thinking('three')]);

  timeline.syncLiveReply(thinking('four'));
  const tools: SessionLiveReply = { sourceMessageId: 'incoming', activity: { phase: 'tools', count: 2 } };
  timeline.syncLiveReply(tools);
  expect(output[2]!.liveReply).toEqual(tools);
  timeline.syncLiveReply(structuredClone(tools));
  await vi.advanceTimersByTimeAsync(100);
  expect(output).toHaveLength(3);

  timeline.syncLiveReply(null);
  expect(output[3]!.liveReply).toBeNull();
});

function draft(text: string): SessionLiveReply {
  return { sourceMessageId: 'incoming', activity: { phase: 'draft', id: 'reply', text } };
}

it('leaves a coalesced reply pending when the request list has not changed', async () => {
  vi.useFakeTimers();
  const timeline = await open();
  const output = updates(timeline);
  timeline.syncLiveReply(draft('one'));
  timeline.syncLiveReply(draft('two'));
  timeline.syncPendingRequests([]);
  expect(output).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(output.map(batch => batch.liveReply)).toEqual([draft('one'), draft('two')]);
});

it('skips the tail read when another update already carried the coalesced reply', async () => {
  vi.useFakeTimers();
  const timeline = await open();
  const output = updates(timeline);
  timeline.syncLiveReply(draft('one'));
  timeline.syncLiveReply(draft('two'));
  timeline.syncRuntime({ lifecycle: 'working', generating: true, backgroundAgentCount: 0 });
  expect(output.map(batch => batch.liveReply)).toEqual([draft('one'), draft('two')]);

  const tail = vi.spyOn(TurnFold.prototype, 'tail');
  try {
    await vi.advanceTimersByTimeAsync(100);
    expect(tail).not.toHaveBeenCalled();
  } finally {
    tail.mockRestore();
  }
  timeline.syncLiveReply(draft('three'));
  await vi.advanceTimersByTimeAsync(100);
  expect(output.map(batch => batch.liveReply)).toEqual([draft('one'), draft('two'), draft('three')]);
});

it('keeps terminal order and sends only terminal rows with changed presentation', async () => {
  const timeline = await open();
  const output = updates(timeline);
  const terminal = (terminalId: string): TerminalState => ({
    terminalId, owner: 'agent', canKill: false, command: 'fixture-command',
    args: [], cwd: process.cwd(), output: '', truncated: false, exitStatus: null,
  });
  const first = terminal('first');
  const second = terminal('second');
  timeline.syncTerminals([first, second]);
  expect(output[0]).toMatchObject({ terminalIds: ['first', 'second'], terminals: [first, second] });
  timeline.syncTerminals([structuredClone(first), structuredClone(second)]);
  expect(output).toHaveLength(1);
  timeline.syncTerminals([second, first]);
  expect(output[1]).toMatchObject({ terminalIds: ['second', 'first'], terminals: [] });
  const updated = { ...first, output: 'text' };
  timeline.syncTerminals([updated]);
  expect(output[2]).toMatchObject({ terminalIds: ['first'], terminals: [updated] });
});

it("carries the runtime's own state whole in every snapshot and batch, its running turn by the timeline's id", async () => {
  const timeline = await open();
  const output = updates(timeline);
  const running: TranscriptTurn = { id: 'S:turn:1', seq: 1, initiator: 'user', items: [{ kind: 'message', id: 'ask', seq: 1, role: 'user', text: 'Go' }] };
  timeline.syncActiveTurn(running);
  // No runtime reports on it yet: readers fall back to reading the turns.
  expect((await timeline.getSnapshot()).runtime).toBeUndefined();
  expect(output.at(-1)!.runtime).toBeUndefined();

  const working = { lifecycle: 'working' as const, generating: true, backgroundCommandTaskIds: ['bg-1'], backgroundAgentCount: 0 };
  timeline.syncRuntime(working);
  expect((await timeline.getSnapshot()).runtime).toEqual({ ...working, activeTurnId: 'S:turn:1' });
  expect(output.at(-1)!.runtime).toEqual({ ...working, activeTurnId: 'S:turn:1' });
  const published = output.length;
  timeline.syncRuntime(structuredClone(working));
  expect(output).toHaveLength(published);

  // The turn ends: the next batch says nothing runs, though the turn is still shown.
  const ready = { ...working, lifecycle: 'ready' as const, generating: false };
  timeline.syncActiveTurn(null);
  timeline.syncRuntime(ready);
  expect(output.at(-1)!.runtime).toEqual({ ...ready, activeTurnId: null });
  expect((await timeline.getSnapshot()).turns.map(turn => turn.id)).toEqual(['S:turn:1']);

  // No runtime reports on it any more: the field goes, so a reader does not keep a stale reading.
  timeline.syncRuntime(null);
  expect(output.at(-1)!.runtime).toBeUndefined();
  expect((await timeline.getSnapshot()).runtime).toBeUndefined();
});

it("carries a start failure's words in every snapshot and batch, never its cause's stack or data", async () => {
  const timeline = await open();
  const output = updates(timeline);
  const said = 'spawn claude ENOENT (PATH=/opt/tools/bin)';
  const cause = { name: 'Error', message: said, code: 'ENOENT', stack: `Error: ${said}\n    at spawn (node:child_process:1)`, data: { argv: ['claude', '--acp'], env: { HOME: '/home/u' } } };
  timeline.syncRuntime({ lifecycle: 'lost', generating: false, backgroundAgentCount: 0, failure: {
    kind: 'start-failed', message: said, error: { type: 'spawn_failed', message: said, cause } } });
  const summary = { kind: 'start-failed', message: said, error: { type: 'spawn_failed', message: said, cause: { name: 'Error', message: said, code: 'ENOENT' } } };
  expect((await timeline.getSnapshot()).runtime?.failure).toEqual(summary);
  expect(output.at(-1)!.runtime?.failure).toEqual(summary);
  // An engine exit has no stack to keep out: it is carried as the runtime said it.
  const exit = { kind: 'adapter-exit' as const, exitCode: null, signal: 'SIGKILL', message: 'killed' };
  timeline.syncRuntime({ lifecycle: 'lost', generating: false, backgroundAgentCount: 0, failure: exit });
  expect((await timeline.getSnapshot()).runtime?.failure).toEqual(exit);
  expect(output.at(-1)!.runtime?.failure).toEqual(exit);
});

it('shows an ACP form question the host holds with its questions, answerable as one', async () => {
  const timeline = await open();
  const questions = [{ question: 'Which?', multiSelect: false, options: [{ optionId: 'a', name: 'A' }] }];
  timeline.syncPendingRequests([{ itemId: 'call-1', kind: 'question', title: 'Which?', options: [], questions,
    askedAt: 10, skippable: true, origin: { source: 'harness-form' } }]);
  expect((await timeline.getSnapshot()).settlements[0]).toMatchObject({ itemId: 'call-1', state: 'pending', questions, askedAt: 10, skippable: true });
});
