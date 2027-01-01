import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut, Timing } from '@gugu/core/local/session-life/types';
import { agentStartPhase, type LifeView } from '@shared/core/sessions/session-life';
import type { LegAdapter, LegStartStep } from './session-life-adapter';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { lifeStore } from './session-pending';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
});
afterEach(() => { fixture.close(); mocks.db = undefined; });

/** The `channel` stage (or `holdAt`) waits until the test opens it; the leg reports its steps through `report`. */
function rig(holdAt: StageName = 'channel', timing: Timing = 'next-tool-call') {
  let agent: (busy: boolean) => void = () => {};
  const channel = Promise.withResolvers<void>();
  let report: ((step: LegStartStep) => void) | null = null;
  const unsubscribed = vi.fn();
  const published: LifeView[] = [];
  const dispatched: { messageId: string; steer: boolean }[] = [];
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing,
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        if (at === holdAt) await channel.promise;
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' }
          : at === 'channel' ? { gen: ctx.gen, timing, nativeSession: null }
            : { at, gen: ctx.gen }) as StageOut[K];
      },
      dispatch: async (_have, row, ctx) => {
        dispatched.push({ messageId: row.message.id, steer: ctx.steer });
        return { result: 'accepted', nativeReceiptId: 'native' };
      },
      teardown: async () => {},
      onExit: () => () => {}, onAgent: (_have, cb) => { agent = cb; return () => {}; },
      onStartStep: (cb) => { report = cb; return unsubscribed; } } satisfies LegAdapter),
    forks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: view => published.push(view), removed: () => {}, failed: vi.fn(), now: Date.now });
  /** The person's own message from the task page: Enter while it shows the agent at work or starting is an insert. */
  const typed = (id: string, insert = false) => owner.enqueue({ sessionId: 's', messageId: id, text: id, kind: 'session-direct',
    delivery: { queue: true, origin: 'manual', ...(insert ? { steerIfBusy: true as const } : {}) } });
  const idle = async () => { agent(false); await owner.quiescent('s'); };
  return { owner, channel, published, dispatched, typed, idle, unsubscribed, report: (step: LegStartStep) => report?.(step), subscribed: () => report !== null };
}

it('shows the step the leg reports inside channel, and drops it once the session is ready', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.owner.enqueue({ sessionId: 's', messageId: 'm', text: 'hi', kind: 'ordinary' });
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  expect(r.subscribed()).toBe(true);
  expect(r.owner.read('s').stage?.step).toBeNull();

  r.report({ at: 'starting-engine', since: 1000 });
  expect(r.owner.read('s').stage?.step).toEqual({ at: 'starting-engine', since: 1000 });
  expect(r.owner.status('s').stage?.step).toEqual({ at: 'starting-engine', since: 1000 });
  expect(r.published.at(-1)?.stage?.step).toEqual({ at: 'starting-engine', since: 1000 });

  r.report({ at: 'opening-session', since: 2000 });
  expect(r.published.at(-1)?.stage?.step).toEqual({ at: 'opening-session', since: 2000 });

  r.channel.resolve();
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('ready');
  expect(r.owner.read('s').stage).toBeNull();
  // A late report after ready changes nothing.
  const count = r.published.length;
  r.report({ at: 'opening-session', since: 3000 });
  expect(r.published.length).toBe(count);
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  expect(r.unsubscribed).toHaveBeenCalled();
});

it('says whether a start continues the engine session, re-read as each run starts', async () => {
  const r = rig(); await r.owner.signIn('A');
  expect(r.owner.read('s').resumes).toBe(false);
  // The first start records the engine's own session id (the ACP leg persists it as the channel opens).
  fixture.sqlite.exec("UPDATE sessions SET provider_session_id = 'native-1' WHERE id = 's'");
  r.owner.enqueue({ sessionId: 's', messageId: 'm', text: 'hi', kind: 'ordinary' });
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  expect(r.owner.read('s').resumes).toBe(true);
  expect(r.owner.status('s').resumes).toBe(true);
  expect(agentStartPhase(r.owner.status('s'), 'idle')).toBe('resuming');
  expect(r.published.at(-1)?.resumes).toBe(true);
  r.channel.resolve();
  await r.owner.quiescent('s');
  expect(agentStartPhase(r.owner.status('s'), 'idle')).toBeNull();
});

it('keeps the step a channel start failed on in its failure', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.owner.enqueue({ sessionId: 's', messageId: 'm', text: 'hi', kind: 'ordinary' });
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  r.report({ at: 'opening-session', since: 2000 });
  expect(agentStartPhase(r.owner.status('s'), 'idle')).toBe('starting');
  r.channel.reject(new Error('handshake closed'));
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('failed'));
  expect(agentStartPhase(r.owner.status('s'), 'idle')).toBe('failed');
  expect(r.owner.read('s').failure).toMatchObject({ at: 'channel', step: 'opening-session', message: 'handshake closed' });
});

it('lets a caller of startAndAwait go on once the engine is up, before its delivery channel comes up', async () => {
  const r = rig(); await r.owner.signIn('A');
  await r.owner.startAndAwait('s');
  expect(r.owner.read('s').kind).toBe('starting');
  expect(r.owner.read('s').stage?.at).toBe('channel');
  r.channel.resolve();
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('ready');
  // A run already up answers at once.
  await r.owner.startAndAwait('s');
});

it('lets a creation go on once the start it sent passed identity, the later stages still running', async () => {
  const r = rig('process'); await r.owner.signIn('A');
  const bound = r.owner.awaitStartIdentity('s').outcome;
  r.owner.start('s');
  await expect(bound).resolves.toBe('bound');
  // Answered on the way: the engine is not up yet (its process stage is held).
  expect(r.owner.read('s').kind).toBe('starting');
  r.channel.resolve();
  await r.owner.quiescent('s');
  await expect(r.owner.awaitStartIdentity('s').outcome).resolves.toBe('bound');
});

it('answers a creation with the cause when its start fails to bind the identity', async () => {
  const r = rig('identity'); await r.owner.signIn('A');
  const bound = r.owner.awaitStartIdentity('s').outcome;
  r.owner.start('s');
  r.channel.reject(new Error('identity unavailable'));
  await expect(bound).rejects.toThrow('identity unavailable');
});

it('follows the run its creation sent: a stop ends it, and a later run is not followed', async () => {
  const r = rig('identity'); await r.owner.signIn('A');
  const bound = r.owner.awaitStartIdentity('s').outcome;
  r.owner.start('s');
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('starting'));
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await expect(bound).resolves.toBe('ended');
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('dormant'));
  // The late answer (its workspace came back after the stop) sends no start.
  await expect(r.owner.awaitStartIdentity('s').outcome).resolves.toBe('ended');
  expect(r.owner.read('s').kind).toBe('dormant');
});

it('drops a cancelled creation wait, and ends one when the session is deleted, leaving no waiter', async () => {
  const r = rig('identity'); await r.owner.signIn('A');
  const waiters = () => (r.owner as unknown as { startWaiters: Map<string, Set<unknown>> }).startWaiters.has('s');
  r.owner.awaitStartIdentity('s').cancel();
  expect(waiters()).toBe(false);
  const deleted = r.owner.awaitStartIdentity('s').outcome;
  r.owner.start('s');
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('starting'));
  const deleting = r.owner.interrupt('s', { k: 'interrupt', reason: 'delete' });
  r.channel.resolve();
  await deleting;
  await expect(deleted).resolves.toBe('ended');
  expect(waiters()).toBe(false);
});

it('starts a session that never started for its address, never one a person stopped', async () => {
  const r = rig('identity'); await r.owner.signIn('A');
  r.owner.startIfNeverHeld('s');
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('starting'));
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('dormant'));
  r.owner.startIfNeverHeld('s');
  await expect(r.owner.awaitStartIdentity('s').outcome).resolves.toBe('ended');
  expect(r.owner.read('s').kind).toBe('dormant');
});

it('takes a delivery queued while the session started into the first turn, ahead of later ones', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.owner.enqueue({ sessionId: 's', messageId: 'first', text: 'first', kind: 'ordinary' });
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  r.owner.enqueue({ sessionId: 's', messageId: 'second', text: 'second', kind: 'ordinary' });
  r.channel.resolve();
  await r.owner.quiescent('s');
  // The first opens the turn; the second goes into it at once, as a delivery arriving after the start would.
  expect(r.dispatched).toEqual([{ messageId: 'first', steer: false }, { messageId: 'second', steer: true }]);
  r.owner.enqueue({ sessionId: 's', messageId: 'third', text: 'third', kind: 'ordinary' });
  await r.owner.quiescent('s');
  expect(r.dispatched.map(d => d.messageId)).toEqual(['first', 'second', 'third']);
});

it.each([
  ['a new agent', (r: ReturnType<typeof rig>) => r.owner.enqueue({ sessionId: 's', messageId: 'one', text: 'one', kind: 'ordinary', turn: { kind: 'prompt', origin: 'manual' } })],
  ['a new agent dispatched from a chat', (r: ReturnType<typeof rig>) => r.owner.enqueue({ sessionId: 's', messageId: 'one', text: 'one', kind: 'ordinary', turn: { kind: 'chat-page-first-turn' } })],
  ['a resting agent', (r: ReturnType<typeof rig>) => r.typed('one')],
])('messages sent one after another while %s starts reach it in that order', async (_name, first) => {
  const r = rig(); await r.owner.signIn('A');
  first(r);
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  r.typed('two', true);
  r.typed('three', true);
  r.channel.resolve();
  await r.owner.quiescent('s');
  // The first opens the turn; what was sent to go in at once goes into that turn, in the order it was sent.
  r.typed('four', true);
  await r.owner.quiescent('s');
  await r.idle();
  expect(r.dispatched).toEqual([{ messageId: 'one', steer: false }, { messageId: 'two', steer: true }, { messageId: 'three', steer: true }, { messageId: 'four', steer: true }]);
});

it('an agent that takes nothing mid-reply gets them turn by turn in that order; an insert still overtakes what waits', async () => {
  const r = rig('channel', 'idle-only'); await r.owner.signIn('A');
  r.typed('one');
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  r.typed('waiting');
  r.typed('two', true);
  r.channel.resolve();
  await r.owner.quiescent('s');
  r.typed('three', true);
  for (let turn = 0; turn < 4; turn++) await r.idle();
  expect(r.dispatched.map(d => d.messageId)).toEqual(['one', 'two', 'three', 'waiting']);
});
