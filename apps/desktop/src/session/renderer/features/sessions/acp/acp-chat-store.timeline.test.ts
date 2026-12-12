// @vitest-environment jsdom
/**
 * The session page draws the session from its timeline alone: what it reads at open, what the host pushes after, and
 * the running turn the timeline's runtime reading names (`splitActiveTurn`). Each turn is drawn once, in one tier.
 */
import { afterEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { HOST_PROMPT_HASH } from '@gugu/session-core/acp/native-prompt';
import { host, installAcpChatStoreHost } from './acp-chat-store.test-host';
import type { TimelineRuntime } from '@gugu/session-core/session-record/contract';
import { observeCommittedTurns } from '@renderer/lib/session-output-observers';

vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: () => {} }));
installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');

// A prompt carries the receipt of what was sent, in the runtime's copy and the record's alike (`host-prompts.ts`): two
// copies of a turn share it, whatever ids each gives the turn. Here the words stand for what was sent.
const turn = (id: string, seq: number, text: string, startedAt = seq * 100): TranscriptTurn => ({
  id, seq, initiator: 'user', startedAt, items: [{ kind: 'message', id: `${id}:m`, seq: 0, role: 'user', text, at: startedAt,
    _meta: { [HOST_PROMPT_HASH]: `sent:${text}` } }],
});
type Internals = {
  session: { sessionState: { current(): { activeTurnId: string | null } } } | null;
  _historyGeneration: number;
  _openHistory(generation: number): Promise<void>;
};
const stores: InstanceType<typeof AcpChatStore>[] = [];
afterEach(() => { for (const store of stores.splice(0)) { (store as unknown as Internals).session = null; store.dispose(); } });

async function opened(turns: TranscriptTurn[], told?: TimelineRuntime) {
  host.show(turns, told);
  const store = new AcpChatStore('s', 'p');
  stores.push(store);
  const internal = store as unknown as Internals;
  await internal._openHistory(internal._historyGeneration);
  return { store, internal };
}
const committedIds = (store: InstanceType<typeof AcpChatStore>) => store.chatState.transcript.state.committedTurns.map((t) => t.id);
const runningId = (store: InstanceType<typeof AcpChatStore>) => store.chatState.transcript.state.activeTurnSnapshot?.id ?? null;
const runtime = (activeTurnId: string | null): TimelineRuntime =>
  ({ lifecycle: activeTurnId ? 'working' : 'ready', activeTurnId, generating: activeTurnId !== null, backgroundCommandTaskIds: [], backgroundAgentCount: 0 });
const done = (one: TranscriptTurn): TranscriptTurn => ({ ...one, endedAt: (one.startedAt ?? 0) + 50, outcome: { kind: 'done' } });

it('draws what the timeline holds, and each snapshot the host pushes after', async () => {
  const { store } = await opened([done(turn('a', 0, 'one')), done(turn('b', 1, 'two'))], runtime(null));
  expect(committedIds(store)).toEqual(['a', 'b']);
  expect(store.historyLoading).toBe(false);
  host.show([done(turn('a', 0, 'one')), done(turn('b', 1, 'two')), done(turn('c', 2, 'three'))], runtime(null));
  expect(committedIds(store)).toEqual(['a', 'b', 'c']);
});

it('draws the turn the runtime names as running, and the rest as finished', async () => {
  const live = turn('runtime-1', 1, 'go');
  const { store } = await opened([done(turn('a', 0, 'one')), live], runtime('runtime-1'));
  expect(committedIds(store)).toEqual(['a']);
  expect(runningId(store)).toBe('runtime-1');
  expect(store.runningTurn?.id).toBe('runtime-1');
});

it('moves a turn from running to finished in one draw when the runtime lets it go', async () => {
  const live = turn('runtime-1', 1, 'go');
  const { store } = await opened([done(turn('a', 0, 'one')), live], runtime('runtime-1'));
  const committed: unknown[] = [];
  const stop = observeCommittedTurns((_target, finished) => committed.push(finished));
  try {
    // The timeline holds the finished turn (its own held copy, or the record's) as the runtime ends it.
    host.show([done(turn('a', 0, 'one')), done(live)], runtime(null));
    expect(runningId(store)).toBeNull();
    expect(committedIds(store)).toEqual(['a', 'runtime-1']);
    expect(store.runningTurn).toBeNull();
    // The port observer hears the finished turn once, as the timeline holds it.
    expect(committed).toEqual([done(live)]);
    host.show([done(turn('a', 0, 'one')), done(live)], runtime(null));
    expect(committed).toHaveLength(1);
  } finally { stop(); }
});

it("draws the first turn's prompt and reply in every frame, from an empty session until its record holds it", async () => {
  const prompt = turn('runtime-first', 0, 'first question');
  const first: TranscriptTurn = {
    ...prompt,
    items: [...prompt.items, { kind: 'message', id: 'reply', seq: 1, role: 'assistant', text: 'first answer', at: 10 }],
  };
  const { store } = await opened([], runtime(null));
  expect(committedIds(store)).toEqual([]);
  const drawnItems = () => ({
    finished: store.chatState.transcript.state.committedTurns.map((t) => t.items),
    running: store.chatState.transcript.state.activeTurnSnapshot?.items ?? null,
  });
  // Running: the timeline holds the runtime's copy, prompt and reply.
  host.show([first], runtime('runtime-first'));
  expect(drawnItems()).toEqual({ finished: [], running: first.items });
  // Ended, its record not read yet: the timeline holds the runtime's copy as finished.
  host.show([done(first)], runtime(null));
  expect(drawnItems()).toEqual({ finished: [first.items], running: null });
  // The record's copy replaces it.
  host.show([{ ...done(first), id: 'recorded-first' }], runtime(null));
  expect(committedIds(store)).toEqual(['recorded-first']);
  expect(drawnItems()).toEqual({ finished: [first.items], running: null });
});

it('draws each push exactly, in order, without dropping or doubling a turn across a handoff', async () => {
  const first = turn('runtime-1', 1, 'go');
  const next = turn('runtime-2', 2, 'more');
  const { store } = await opened([done(turn('a', 0, 'one')), first], runtime('runtime-1'));
  // Each push and what the page must draw right after it: the finished turns in order, and the running one.
  const pushes: Array<[TranscriptTurn[], TimelineRuntime | undefined, string[], string | null]> = [
    [[done(turn('a', 0, 'one')), first], runtime('runtime-1'), ['a'], 'runtime-1'],
    [[done(turn('a', 0, 'one')), done(first)], runtime(null), ['a', 'runtime-1'], null],
    [[done(turn('a', 0, 'one')), done(first), next], runtime('runtime-2'), ['a', 'runtime-1'], 'runtime-2'],
    // The record's copy of the first turn replaces the runtime's held copy in place.
    [[done(turn('a', 0, 'one')), done(turn('s:node-7', 1, 'go')), next], runtime('runtime-2'), ['a', 's:node-7'], 'runtime-2'],
    [[done(turn('a', 0, 'one')), done(turn('s:node-7', 1, 'go')), done(next)], runtime(null), ['a', 's:node-7', 'runtime-2'], null],
  ];
  for (const [turns, told, finished, running] of pushes) {
    host.show(turns, told);
    expect({ finished: committedIds(store), running: runningId(store) }).toEqual({ finished, running });
  }
});

it('draws an open record turn as finished when its runtime is not running it', async () => {
  // A record without turn ends keeps its last turn open; the runtime says nothing runs.
  const { store } = await opened([done(turn('a', 0, 'one')), turn('b', 1, 'two')], runtime(null));
  expect(committedIds(store)).toEqual(['a', 'b']);
  expect(runningId(store)).toBeNull();
});

it('takes the running turn from the session state when the host sends no runtime reading (a host before it)', async () => {
  const turns = [done(turn('a', 0, 'one')), turn('b', 1, 'two')];
  const { store, internal } = await opened(turns);
  // No session attached: nothing runs, though the record keeps its last turn open.
  expect(runningId(store)).toBeNull();
  expect(committedIds(store)).toEqual(['a', 'b']);
  internal.session = { sessionState: { current: () => ({ activeTurnId: 'b' }) } };
  host.show(turns);
  expect(runningId(store)).toBe('b');
  expect(committedIds(store)).toEqual(['a']);
});

it('puts an owner notification made by the running turn into that turn', async () => {
  const live = turn('runtime-1', 1, 'work');
  const notice: TranscriptTurn = { id: 'owner-notify:r', seq: 2, initiator: 'agent', startedAt: 150, items: [
    { kind: 'message', id: 'owner-notify:r:m', seq: 0, role: 'assistant', text: 'Review', at: 150,
      ownerNotification: { requestId: '11111111-1111-4111-8111-111111111111', requestHash: 'hash', sourceTurnId: 'runtime-1' } },
  ] };
  const { store } = await opened([done(turn('a', 0, 'one')), live, notice], runtime('runtime-1'));
  expect(committedIds(store)).toEqual(['a']);
  expect(store.chatState.transcript.state.activeTurnSnapshot?.items.map((item) => item.id)).toEqual(['runtime-1:m', 'owner-notify:r:m']);
});

it("keeps a running turn starting, for the composer too, until its agent's lifecycle works (gugu-dev#2316)", async () => {
  // The runtime's turn (`activeTurnId`) opens before its lifecycle moves to working: for those frames the turn is drawn
  // running, but only the lifecycle says whether the agent works.
  const opening = turn('runtime-1', 1, 'go');
  const { store, internal } = await opened([done(turn('a', 0, 'one')), opening], runtime('runtime-1'));
  let lifecycle = 'ready';
  internal.session = { sessionState: { current: () => ({ activeTurnId: 'runtime-1', lifecycle, pendingPermissions: [] }) } } as never;
  host.show([done(turn('a', 0, 'one')), opening], runtime('runtime-1'));
  expect(runningId(store)).toBe('runtime-1');
  expect(store.affordances.isWorking).toBe(true);
  lifecycle = 'working';
  expect(store.affordances.isWorking).toBe(true);
  // A turn the agent answered in is not starting again when its lifecycle settles before the turn closes.
  const answered: TranscriptTurn = { ...opening, items: [...opening.items, { kind: 'message', id: 'runtime-1:r', seq: 1, role: 'assistant', text: 'ok', at: 150 }] };
  lifecycle = 'ready';
  host.show([done(turn('a', 0, 'one')), answered], runtime('runtime-1'));
  expect(store.affordances.isWorking).toBe(false);
});

const said = (one: TranscriptTurn, ...texts: string[]): TranscriptTurn => ({
  ...one,
  items: [...one.items, ...texts.map((text, at) => ({ kind: 'message' as const, id: `${one.id}:r${at}`, seq: at + 1, role: 'assistant' as const, text, at: 150 + at }))],
});

it('patches the running turn in place when a push only adds to it', async () => {
  const before = done(turn('a', 0, 'one')), live = turn('runtime-1', 1, 'go');
  const { store } = await opened([before, said(live, 'first')], runtime('runtime-1'));
  const { transcript } = store.chatState;
  const finished = transcript.history.get(), drawn = transcript.activeTurn.get();
  host.show([before, said(live, 'first', 'second')], runtime('runtime-1'));
  expect(transcript.activeTurn.get()!.items.map(item => item.id)).toEqual(['runtime-1:m', 'runtime-1:r0', 'runtime-1:r1']);
  // Neither the finished turns nor the running one were replaced. That each unchanged item stays too needs the client build
  // of Solid: tests/browser/running-turn-patch.test.ts.
  expect.soft(transcript.activeTurn.get()).toBe(drawn);
  expect.soft(transcript.history.get()).toBe(finished);
});

it('draws the new words of a row it patched in place', async () => {
  const before = done(turn('a', 0, 'one')), live = turn('runtime-1', 1, 'go');
  const { store } = await opened([before, said(live, 'fir')], runtime('runtime-1'));
  host.show([before, said(live, 'first')], runtime('runtime-1'));
  expect(store.chatState.transcript.activeTurn.get()).toEqual(said(live, 'first'));
});

it('draws another running turn whole while the finished ones stay', async () => {
  const before = done(turn('a', 0, 'one')), placeholder = { ...turn('queued-1', 1, 'go'), outcome: { kind: 'done' as const } }, next = turn('runtime-2', 1, 'other');
  const { store } = await opened([before, placeholder], runtime('queued-1'));
  host.show([before, next], runtime('runtime-2'));
  expect(committedIds(store)).toEqual(['a']);
  expect(store.chatState.transcript.activeTurn.get()).toEqual(next);
  expect(store.chatState.transcript.state.turnStatus).toBe('generating');
  host.show([before], runtime(null));
  expect(runningId(store)).toBeNull();
  expect(store.chatState.transcript.state.turnStatus).toBe('done');
});

it('replaces the finished turns when one ends, an older page comes, or a copy is read again', async () => {
  const before = done(turn('a', 1, 'one')), live = turn('runtime-1', 2, 'go');
  const { store } = await opened([before, live], runtime('runtime-1'));
  const { transcript } = store.chatState;
  const older = done(turn('older', 0, 'zero'));
  host.show([older, before, live], runtime('runtime-1'));
  expect(transcript.history.get()).toEqual([older, before]);
  // The same ids read again from the record are other objects: the page draws the new ones.
  const again = said(before, 'recorded');
  host.show([older, again, live], runtime('runtime-1'));
  expect(transcript.history.get()).toEqual([older, again]);
  host.show([older, again, done(live)], runtime(null));
  expect(transcript.history.get()).toEqual([older, again, done(live)]);
  expect(runningId(store)).toBeNull();
  expect(transcript.findItemById('runtime-1:m')).toEqual(live.items[0]);
});
