import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { ExitFact, Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { LegAdapter } from './session-life-adapter';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { lifeStore } from './session-pending';
const settle = vi.hoisted(() => ({ closeFork: vi.fn(async (_id: string) => {}), release: vi.fn(async (_id: string | null) => {}) }));
vi.mock('@main/core/sessions/runtime-fork-ownership', async (original) => ({
  ...(await original<object>()), closeRuntimeForkOwnershipForRuntimeSession: settle.closeFork,
}));
vi.mock('@main/core/acp/emdash-platform-injector', async (original) => ({
  ...(await original<object>()), releaseEmdashPlatformSession: settle.release,
}));
vi.mock('@main/core/asks/human-tool-wait', () => ({ stopHumanToolWaits: () => {} }));
import { stopAcpSessionAndSettle } from '@main/core/acp/runtime-process/host';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
});
afterEach(() => { fixture.close(); mocks.db = undefined; });

const MCP_CLOSED = 'handshaking with MCP server failed: error sending request for url (http://127.0.0.1:61444/mcp/slot)';

/**
 * One host process over the shared SQLite fixture. A second `host()` is the process after the restart.
 * `channel` is the engine's MCP handshake (#3884): it waits on whatever `handshake` the test hands it.
 */
function host(teardown: LegAdapter['teardown'] = async () => {}) {
  let handshake: () => Promise<void> = async () => {};
  const stages: StageName[] = [];
  const exits: ((exit: ExitFact) => void)[] = [];
  const dispatch = vi.fn<LegAdapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'native' }));
  const reportFailure = vi.fn(async (_rows: readonly unknown[], _cause: unknown) => {});
  const failed = vi.fn((_sessionId: string, _error: unknown) => {});
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        stages.push(at);
        if (at === 'channel') await handshake();
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      }, dispatch, teardown,
      onExit: (_have, cb) => { exits.push(cb); return () => {}; }, onAgent: () => () => {} }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure, publish: () => {}, removed: () => {}, failed, refuseOutsideHome: () => {}, now: Date.now });
  const startFailures = () => failed.mock.calls.map(([, error]) => String(error)).filter(text => text.includes('Start stage'));
  return { owner, stages, exits, dispatch, letGo: async () => {}, reportFailure, startFailures,
    handshake: (next: () => Promise<void>) => { handshake = next; },
    send: (id: string) => owner.enqueue({ sessionId: 's', messageId: id, text: id, kind: 'session-direct' }) };
}

it('control: without the quit gate an endpoint that closes mid-handshake leaves the session failed and tells its row', async () => {
  const old = host(); await old.owner.signIn('A');
  const endpoint = Promise.withResolvers<void>();
  old.handshake(() => endpoint.promise);
  const row = old.send('scheduled');
  await vi.waitFor(() => expect(old.owner.read('s').stage?.at).toBe('channel'));
  endpoint.reject(new Error(MCP_CLOSED));
  await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('failed');
  expect(old.reportFailure).toHaveBeenCalledOnce();
  expect(old.startFailures()).toHaveLength(1);
  expect(lifeStore.row('s', row.seq).state).toBe('queued');
  // After the restart the session still shows the failure: hydrate does not start a row behind its failure barrier.
  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(next.owner.read('s').kind).toBe('failed');
  expect(next.dispatch).not.toHaveBeenCalled();
  await next.owner.signOut();
  await old.owner.signOut();
});

it('a start in flight when the host quits holds its row; the next host delivers it and nothing reports a failure', async () => {
  const old = host(); await old.owner.signIn('A');
  const endpoint = Promise.withResolvers<void>();
  old.handshake(() => endpoint.promise);
  const row = old.send('scheduled');
  await vi.waitFor(() => expect(old.owner.read('s').stage?.at).toBe('channel'));
  old.owner.beginHostQuit();
  endpoint.reject(new Error(MCP_CLOSED)); // the shutdown closes the endpoint under the engine
  await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('dormant');
  expect(lifeStore.read('s').hold).toMatchObject({ reason: 'sign-out', ownerUserId: 'A' });
  expect(lifeStore.row('s', row.seq).state).toBe('queued');
  expect(old.reportFailure).not.toHaveBeenCalled();
  expect(old.startFailures()).toEqual([]);
  expect(old.dispatch).not.toHaveBeenCalled();

  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(next.dispatch).toHaveBeenCalledOnce();
  expect(next.dispatch.mock.calls[0]![1].message.id).toBe('scheduled');
  expect(next.reportFailure).not.toHaveBeenCalled();
  await next.owner.signOut();
});

it('while the host quits nothing starts, and a scheduled recovery waits instead of spending a reservation', async () => {
  const old = host(); await old.owner.signIn('A');
  old.owner.beginHostQuit();
  const row = old.send('during-quit');
  await old.owner.quiescent('s');
  expect(old.stages).toEqual([]);
  expect(lifeStore.row('s', row.seq).state).toBe('queued');
  expect(() => old.owner.start('s')).toThrow(/quitting/);
  expect(old.owner.startAfterOutage(() => {})).toEqual([]);
  expect(old.owner.recoverQueuedDelivery('s', 'during-quit', true)).toEqual({ state: 'waiting' });
  expect(old.stages).toEqual([]);

  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(next.dispatch).toHaveBeenCalledOnce();
  await next.owner.signOut();
});

it('a start the lifecycle makes on its own during the quit (an engine exit with input waiting) runs no stage', async () => {
  const old = host(); await old.owner.signIn('A');
  const first = old.send('first'); await old.owner.quiescent('s');
  expect(lifeStore.row('s', first.seq).state).toBe('accepted');
  old.owner.beginHostQuit();
  const second = old.send('second'); await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('ready');
  const stagesBefore = old.stages.length;
  old.exits.at(-1)!({ processExited: true, cause: { name: 'Error', message: 'engine stopped with the host' }, code: 0, signal: null });
  await old.owner.quiescent('s');
  expect(old.stages.length).toBe(stagesBefore);
  expect(old.owner.read('s').kind).toBe('dormant');
  expect(lifeStore.row('s', second.seq).state).toBe('queued');
  expect(old.dispatch).toHaveBeenCalledOnce();
  expect(old.startFailures()).toEqual([]);

  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(lifeStore.row('s', second.seq).state).toBe('accepted');
  expect(next.dispatch.mock.calls.map(([, sent]) => sent.message.id)).toEqual(['second']);
  await next.owner.signOut();
});

/**
 * gugu-dev#1995 The ACP leg's own stop over a worker that is up (⌘Q: the quit stops sessions while the worker lives)
 * or already gone (the whole process tree got SIGTERM and the worker died a few ms before the quit reached the session).
 * The client fails every call the way a dead worker's wire does.
 */
function acpTeardown(running: boolean): LegAdapter['teardown'] {
  const dead = async () => { if (!running) throw new Error('Managed process is not running'); return null; };
  const client = { stopSession: async () => { await dead(); return { success: true, data: undefined }; }, adapterProvenance: dead };
  return () => stopAcpSessionAndSettle({ client: client as never, running: () => running }, 's');
}

/** One ready session that the quit stops (embedded-boot's stopper: interrupt user-stop), then the next host. */
async function quitThenRestart(teardown: LegAdapter['teardown']) {
  const old = host(teardown); await old.owner.signIn('A');
  old.send('first'); await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('ready');
  old.owner.beginHostQuit();
  await old.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await old.owner.quiescent('s');
  const ended = { kind: old.owner.read('s').kind, hold: lifeStore.read('s').hold, failures: old.reportFailure.mock.calls.length };
  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  const reopened = next.owner.read('s').kind;
  next.send('after-restart'); await next.owner.quiescent('s');
  const delivered = next.dispatch.mock.calls.map(([, sent]) => sent.message.id);
  await next.owner.signOut();
  return { ended, reopened, delivered };
}

async function freshFixture() {
  fixture.close();
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
}

it('#1995 a worker killed before the quit reaches its session ends the session where ⌘Q does: same state, same hold, usable after restart', async () => {
  const cmdQ = await quitThenRestart(acpTeardown(true));
  expect(cmdQ.ended).toMatchObject({ kind: 'dormant', hold: { reason: 'user-stop' }, failures: 0 });
  expect(cmdQ.delivered).toEqual(['after-restart']);
  await freshFixture();
  const sigterm = await quitThenRestart(acpTeardown(false));
  expect(sigterm).toEqual(cmdQ);
});

it('#1995 control: a teardown that throws on the dead worker (the old stop) leaves the session failed with an effect-fault hold', async () => {
  const old = host(async () => { throw new Error('Managed process is not running'); }); await old.owner.signIn('A');
  old.send('first'); await old.owner.quiescent('s');
  old.owner.beginHostQuit();
  await old.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('failed');
  expect(lifeStore.read('s').hold).toMatchObject({ reason: 'effect-fault' });
});

it('#1995 a worker that exits for good (no restart left) leaves its ready session dormant, not failed', async () => {
  const old = host(acpTeardown(false)); await old.owner.signIn('A');
  old.send('first'); await old.owner.quiescent('s');
  old.exits.at(-1)!({ processExited: true, cause: { name: 'AcpSessionGone', message: 'ACP runtime exited' }, code: null, signal: null });
  await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('dormant');
  expect(lifeStore.read('s').hold).toBeNull();
  await old.owner.signOut();
});

/** The app quits: starts are held, then every open session is torn down with its workspace, as the host does. */
async function quit(old: ReturnType<typeof host>) {
  old.owner.beginHostQuit();
  await old.owner.stopForTeardown('s');
  await old.owner.quiescent('s');
}

it('a session whose start failed starts on the next message after the app was quit and opened again, not before', async () => {
  const old = host(); await old.owner.signIn('A');
  old.handshake(async () => { throw new Error('engine missing'); });
  old.send('first'); await old.owner.quiescent('s');
  expect(old.owner.read('s').kind).toBe('failed');
  await quit(old);

  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(next.owner.read('s')).toMatchObject({ kind: 'failed' });
  expect(next.owner.read('s').awaitsPerson).toBeUndefined();
  expect(next.stages).toEqual([]);
  next.send('second'); await next.owner.quiescent('s');
  expect(next.dispatch.mock.calls.map(([, sent]) => sent.message.id)).toEqual(['first', 'second']);
  await next.owner.signOut();
});

it('a failed start the person stopped still waits for them after the app was quit and opened again', async () => {
  const old = host(); await old.owner.signIn('A');
  old.handshake(async () => { throw new Error('engine missing'); });
  old.send('first'); await old.owner.quiescent('s');
  await old.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await quit(old);
  const next = host(); await next.owner.signIn('A'); next.send('second'); await next.owner.quiescent('s');
  expect(next.owner.read('s')).toMatchObject({ kind: 'failed', awaitsPerson: true });
  expect(next.stages).toEqual([]);
  await next.owner.signOut();
});

it.each(['stopped by the person', 'idle', 'running'])('a session %s when the app quits is as before when it opens again: at rest, not started', async (was) => {
  const old = host(); await old.owner.signIn('A');
  if (was !== 'idle') { old.send('first'); await old.owner.quiescent('s'); expect(old.owner.read('s').kind).toBe('ready'); }
  if (was === 'stopped by the person') await old.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await quit(old);
  const next = host(); await next.owner.signIn('A'); await next.owner.quiescent('s');
  expect(next.owner.read('s')).toMatchObject({ kind: 'dormant', hold: 'user-stop' });
  expect(next.stages).toEqual([]);
  await next.owner.signOut();
});
