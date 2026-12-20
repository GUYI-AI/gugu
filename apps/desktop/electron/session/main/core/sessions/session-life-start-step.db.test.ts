import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { LifeView } from '@shared/core/sessions/session-life';
import type { LegAdapter, LegStartStep } from './session-life-adapter';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { lifeStore } from './session-pending';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,config) VALUES ('s','p','S','{"version":"1","type":"acp","agentDisplayName":"S"}')");
});
afterEach(() => { fixture.close(); mocks.db = undefined; });

/** The `channel` stage (or `holdAt`) waits until the test opens it; the leg reports its steps through `report`. */
function rig(holdAt: StageName = 'channel') {
  const channel = Promise.withResolvers<void>();
  let report: ((step: LegStartStep) => void) | null = null;
  const unsubscribed = vi.fn();
  const published: LifeView[] = [];
  const dispatched: { messageId: string; steer: boolean }[] = [];
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        if (at === holdAt) await channel.promise;
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' }
          : at === 'channel' ? { gen: ctx.gen, timing: 'next-tool-call', nativeSession: null }
            : { at, gen: ctx.gen }) as StageOut[K];
      },
      dispatch: async (_have, row, ctx) => {
        dispatched.push({ messageId: row.message.id, steer: ctx.steer });
        return { result: 'accepted', nativeReceiptId: 'native' };
      },
      teardown: async () => {},
      onExit: () => () => {}, onAgent: () => () => {},
      onStartStep: (cb) => { report = cb; return unsubscribed; } } satisfies LegAdapter),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: view => published.push(view), removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  return { owner, channel, published, dispatched, unsubscribed, report: (step: LegStartStep) => report?.(step), subscribed: () => report !== null };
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
  await r.owner.signOut();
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
  expect(r.published.at(-1)?.resumes).toBe(true);
  r.channel.resolve();
  await r.owner.quiescent('s');
  await r.owner.signOut();
});

it('keeps the step a channel start failed on in its failure', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.owner.enqueue({ sessionId: 's', messageId: 'm', text: 'hi', kind: 'ordinary' });
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('channel'));
  r.report({ at: 'opening-session', since: 2000 });
  r.channel.reject(new Error('handshake closed'));
  await vi.waitFor(() => expect(r.owner.read('s').kind).toBe('failed'));
  expect(r.owner.read('s').failure).toMatchObject({ at: 'channel', step: 'opening-session', message: 'handshake closed' });
  await r.owner.signOut();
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
  await r.owner.signOut();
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
  await r.owner.signOut();
});

it('answers a creation with the cause when its start fails to bind the identity', async () => {
  const r = rig('identity'); await r.owner.signIn('A');
  const bound = r.owner.awaitStartIdentity('s').outcome;
  r.owner.start('s');
  r.channel.reject(new Error('identity unavailable'));
  await expect(bound).rejects.toThrow('identity unavailable');
  await r.owner.signOut();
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
  await r.owner.signOut();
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
  await r.owner.signOut();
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
  await r.owner.signOut();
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
  await r.owner.signOut();
});
