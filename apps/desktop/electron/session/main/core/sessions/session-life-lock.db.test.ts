import Database from 'better-sqlite3';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { NativeInputEvidence, NativeInputLookup } from '@gugu/core/local/agent/deliveryIdentity';
import type { LegAdapter, PendingRow } from './session-life-adapter';
import { SessionLife } from './session-life';
import { readNativeInputTail } from '@gugu/session-core/session-record';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, nativePath: '' }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
vi.mock('../session-timeline/session-rows', () => ({
  readSessionRow: () => fixture.sqlite.prepare('SELECT provider, provider_session_id AS providerSessionId, runtime FROM sessions WHERE id = ?').get('s'),
  locateRow: (row: { providerSessionId: string }) => ({ supported: true, locator: { harness: 'codex', providerSessionId: row.providerSessionId, roots: [] } }),
}));
vi.mock('../acp/agent-status-bridge', () => ({ acpAgentStatusBridge: { current: () => new Map([['s', { providerId: 'codex', transcriptPath: mocks.nativePath }]]) } }));
import { nativePendingInputLookup } from './session-pending-history';
import { lifeStore } from './session-pending';
import { rowDelivery } from '@shared/core/sessions/session-life';

let fixture: Awaited<ReturnType<typeof openFixture>>;
let blocker: Database.Database;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
  fixture.sqlite.pragma('busy_timeout=1');
  blocker = new Database(fixture.sqlite.name);
});
afterEach(() => { blocker.close(); fixture.close(); mocks.db = undefined; });

function lock() { blocker.exec("BEGIN IMMEDIATE; UPDATE projects SET name='locked' WHERE id='p'"); }
function rig(ownedBy = async () => true, nativeInputs?: NativeInputLookup) {
  let exit: Parameters<LegAdapter['onExit']>[1] | undefined;
  let agent: ((busy: boolean) => void) | undefined;
  const run = vi.fn<(at: StageName) => void>();
  const dispatch = vi.fn<LegAdapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'native' }));
  const teardown = vi.fn<LegAdapter['teardown']>(async () => {});
  const failed = vi.fn();
  const store = { ...lifeStore, commit: vi.fn(lifeStore.commit) };
  const letGo = vi.fn(async (_row: PendingRow) => {});
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => store,
    adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        run(at);
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      }, dispatch, teardown,
      onExit: (_have, cb) => { exit = cb; return () => {}; }, onAgent: (_have, cb) => { agent = cb; return () => {}; } }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy,
    ...(nativeInputs ? { nativeInputs: () => nativeInputs } : {}),
    markRead: async () => {}, letGo, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed, refuseOutsideHome: () => {}, now: Date.now });
  return { owner, store, failed, run, dispatch, teardown, letGo, exit: () => exit!({ cause: { name: 'Exit', message: 'gone' }, code: 1, signal: null }),
    /** The agent finished what it was doing: a waiting message goes now. */
    idle: () => agent!(false),
    send: (id: string) => owner.enqueue({ sessionId: 's', messageId: id, text: id, kind: 'ordinary' }) };
}

it('keeps an accepted receipt through a same-process write transaction, then admits later events exactly once', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.dispatch.mockImplementationOnce(async () => { lock(); return { result: 'accepted', nativeReceiptId: 'first' }; });
  const first = r.send('first'); const second = r.send('second');
  await vi.waitFor(() => expect(r.failed).toHaveBeenCalledTimes(1));
  expect(lifeStore.row('s', first.seq).state).toBe('dispatching');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  let drained = false;
  const draining = r.owner.quiescent('s').then(() => { drained = true; });
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(drained).toBe(false);
  blocker.exec('COMMIT');
  await draining;
  // The second goes into the turn the first started once the lock lets go, exactly once.
  expect([first, second].map(row => lifeStore.row('s', row.seq).state)).toEqual(['accepted', 'accepted']);
  expect(r.dispatch.mock.calls.map(call => [call[1].message.id, call[2].steer])).toEqual([['first', false], ['second', true]]);
  r.idle(); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(2);
  r.send('third'); r.idle(); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(3);
  await r.owner.signOut();
});

it('retries a stage decision after one BUSY without rerunning the completed stage', async () => {
  const r = rig(); await r.owner.signIn('A');
  const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY_SNAPSHOT' });
  let once = true;
  r.store.commit.mockImplementation((id, effects) => {
    if (once && effects.some(effect => effect.e === 'run-stage' && effect.at === 'workspace')) { once = false; throw busy; }
    lifeStore.commit(id, effects);
  });
  r.send('first'); await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('ready');
  expect(r.run.mock.calls.map(call => call[0])).toEqual(['identity', 'workspace', 'capabilities', 'platform', 'cli', 'process', 'channel']);
  r.send('next'); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(2);
  await r.owner.signOut();
});

it('recovers a fault commit after teardown fails under a lock, and the effect chain accepts a new start', async () => {
  const r = rig(); await r.owner.signIn('A'); r.owner.start('s'); await r.owner.quiescent('s');
  r.teardown.mockImplementationOnce(async () => { lock(); throw new Error('teardown failed'); });
  r.exit();
  await vi.waitFor(() => expect(r.failed).toHaveBeenCalledTimes(2));
  blocker.exec('COMMIT');
  await r.owner.quiescent('s');
  expect(r.owner.read('s')).toMatchObject({ kind: 'failed', failure: { message: 'teardown failed' } });
  r.owner.start('s'); await r.owner.quiescent('s');
  r.send('after-fault'); await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('ready');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  await r.owner.signOut();
});

it('applies an interrupt queued behind a failed stage commit before running that stage', async () => {
  const r = rig(); await r.owner.signIn('A');
  let once = true;
  r.store.commit.mockImplementation((id, effects) => {
    if (once && effects.some(effect => effect.e === 'run-stage' && effect.at === 'workspace')) {
      once = false;
      throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
    }
    lifeStore.commit(id, effects);
  });
  r.send('queued');
  // Let identity finish and queue its uncommitted stage-ok, without running the retry timer.
  for (let n = 0; n < 20 && !r.failed.mock.calls.length; n++) await Promise.resolve();
  expect(r.failed).toHaveBeenCalledTimes(1);
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  expect(r.run.mock.calls.map(call => call[0])).toEqual(['identity']);
  expect(r.owner.read('s').kind).toBe('dormant');
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('contains a permanent fault-commit failure without poisoning the next explicit start', async () => {
  const r = rig(); await r.owner.signIn('A'); r.owner.start('s'); await r.owner.quiescent('s');
  r.teardown.mockRejectedValueOnce(new Error('teardown failed'));
  let once = true;
  r.store.commit.mockImplementation((id, effects) => {
    if (once && effects.some(effect => effect.e === 'write-hold' && effect.hold?.reason === 'effect-fault')) { once = false; throw new Error('disk full'); }
    lifeStore.commit(id, effects);
  });
  r.exit(); await r.owner.quiescent('s');
  expect(r.failed.mock.calls.map(call => String(call[1]))).toEqual(['Error: teardown failed', 'Error: disk full']);
  r.owner.start('s'); await r.owner.quiescent('s');
  r.send('after-fault'); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  await r.owner.signOut();
});


function interrupted(id = 'interrupted') {
  const input = { sessionId: 's', messageId: id, text: 'original envelope', kind: 'session-direct' as const };
  const seq = lifeStore.enqueue(input).seq;
  lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'dispatching', attempt: 1 as never } }]);
  return { input, seq };
}

it('restart claims unknown without dispatch; a durable echo settles it automatically without starting', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  expect(lifeStore.row('s', seq).state).toBe('unknown');
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.reconcileUnknownRows('s', async input => { expect(input.id).toBe('interrupted'); return { state: 'received', nativeReceiptId: 'native-user' }; });
  expect(lifeStore.row('s', seq).state).toBe('accepted');
  expect(r.run).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
});

it('a missing echo stays unknown across opening; only an explicit resend dispatches the original row once', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  await r.owner.reconcileUnknownRows('s', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
  await Promise.all([r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const })), r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }))]);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(lifeStore.row('s', seq).message).toMatchObject({ id: 'interrupted', text: 'original envelope' });
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id='s'").get()).toEqual({ n: 1 });
});

it('rechecks history on click: a newly landed input is accepted without a second dispatch', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  await r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'received', nativeReceiptId: 'native-after-open' }));
  expect(lifeStore.row('s', seq).state).toBe('accepted'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('history read failure cannot requeue an unknown receipt', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => { throw new Error('history unavailable'); })).rejects.toThrow('history unavailable');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('sign-out during history lookup cannot requeue or dispatch on another account', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  let finish!: (value: NativeInputEvidence) => void;
  const lookup = new Promise<NativeInputEvidence>(resolve => { finish = resolve; });
  let entered!: () => void; const began = new Promise<void>(resolve => { entered = resolve; });
  const retry = r.owner.retryUnknownRow('s', 'interrupted', () => { entered(); return lookup; });
  await began; await r.owner.signOut(); finish({ state: 'absent', reason: 'native_input_absent' });
  await expect(retry).rejects.toThrow('session changed');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('rejects a foreign account and never clears an archived session hold', async () => {
  const { seq } = interrupted(); let own = true; const r = rig(async () => own); await r.owner.signIn('A');
  own = false;
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }))).rejects.toThrow('account cannot');
  own = true; await r.owner.interrupt('s', { k: 'interrupt', reason: 'archive' });
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }))).rejects.toThrow('cannot resend');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});


it('a stop completed during recovery wins over the older resend intent', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  let finish!: (value: NativeInputEvidence) => void, entered!: () => void;
  const lookup = new Promise<NativeInputEvidence>(resolve => { finish = resolve; });
  const began = new Promise<void>(resolve => { entered = resolve; });
  const retry = r.owner.retryUnknownRow('s', 'interrupted', () => { entered(); return lookup; });
  await began;
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  expect(r.owner.read('s')).toMatchObject({ kind: 'dormant', hold: 'user-stop' });
  finish({ state: 'absent', reason: 'native_input_absent' });
  await expect(retry).rejects.toThrow('session changed');
  expect(lifeStore.row('s', seq).state).toBe('unknown');
  expect(r.owner.read('s')).toMatchObject({ kind: 'dormant', hold: 'user-stop' });
  expect(r.run).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
});

it('a fresh explicit resend after the stop is allowed without replaying a second copy', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
});


it('a refused foreign input never creates an entry that a later sign-out can mutate', async () => {
  const { seq } = interrupted();
  lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'unknown' } }]);
  const r = rig(async () => false); await r.owner.signIn('A');
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }))).rejects.toThrow('account cannot');
  await r.owner.signOut();
  expect(lifeStore.read('s').hold).toBeNull();
  expect(lifeStore.row('s', seq).state).toBe('unknown');
});


it('sign-out during the ownership check cannot create a late recovery entry', async () => {
  const { seq } = interrupted();
  lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'unknown' } }]);
  let check: () => Promise<boolean> = async () => false;
  const r = rig(() => check()); await r.owner.signIn('A');
  let finish!: (value: boolean) => void, entered!: () => void;
  const began = new Promise<void>(resolve => { entered = resolve; });
  check = () => { entered(); return new Promise<boolean>(resolve => { finish = resolve; }); };
  const retry = r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  await began; await r.owner.signOut(); finish(true);
  await expect(retry).rejects.toThrow('account cannot');
  check = async () => false;
  await r.owner.signIn('B'); await r.owner.signOut();
  expect(lifeStore.read('s').hold).toBeNull(); expect(lifeStore.row('s', seq).state).toBe('unknown');
});

function refused(id = 'refused', kind: 'session-direct' | 'inbox-batch' = 'session-direct') {
  const seq = kind === 'inbox-batch'
    ? lifeStore.enqueue({ sessionId: 's', text: 'batch', kind, sources: [{ agentUserId: 'agent', row: { id: 'cloud-source', content: 'batch' } as never }] }).seq
    : lifeStore.enqueue({ sessionId: 's', messageId: id, text: 'typed words', kind }).seq;
  lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'failed', cause: { name: 'AdmissionDeclined', message: 'declined' } } }]);
  return seq;
}

it('a failed row a person resends goes out once, without a history lookup, as the same row', async () => {
  const seq = refused(); const r = rig(); await r.owner.signIn('A');
  expect(r.owner.read('s').pending.items.find(row => row.messageId === 'refused')).toMatchObject({ state: 'failed', resendable: true, discardable: true });
  const lookup = vi.fn(async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  await Promise.all([r.owner.retryUnknownRow('s', 'refused', lookup), r.owner.retryUnknownRow('s', 'refused', lookup)]);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  await r.owner.quiescent('s');
  expect(lookup).not.toHaveBeenCalled();
  expect(lifeStore.row('s', seq).state).toBe('accepted');
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id='s'").get()).toEqual({ n: 1 });
});

it.each(['failed', 'unknown'])('a %s row a person resends is timed from the resend', async state => {
  const seq = state === 'failed' ? refused('late') : interrupted().seq; const r = rig(); await r.owner.signIn('A');
  fixture.sqlite.prepare('UPDATE session_pending SET enqueued_at=? WHERE seq=?').run('2026-01-01T00:00:00.000Z', seq);
  const before = Date.now();
  await r.owner.retryUnknownRow('s', state === 'failed' ? 'late' : 'interrupted', async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(r.dispatch.mock.calls[0]![1].sentAt).toBeGreaterThanOrEqual(before);
});

it('discarding a failed or unknown row removes it and its message for good', async () => {
  refused(); interrupted(); const r = rig(); await r.owner.signIn('A');
  expect(r.owner.read('s').pending.items.map(row => row.state)).toEqual(['failed', 'unknown']);
  r.owner.discardRow('s', 'refused'); r.owner.discardRow('s', 'interrupted');
  expect(r.owner.read('s').pending.items).toEqual([]);
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM messages WHERE id IN ('refused','interrupted')").get()).toEqual({ n: 0 });
  await r.owner.signOut();
  const again = rig(); await again.owner.signIn('A');
  expect(again.owner.read('s').pending.items).toEqual([]);
  expect(again.dispatch).not.toHaveBeenCalled();
});

it('a failed inbox batch is not resent (its sources were told) but can be let go', async () => {
  refused('batch', 'inbox-batch'); const r = rig(); await r.owner.signIn('A');
  const row = r.owner.read('s').pending.items[0]!;
  expect(row).toMatchObject({ state: 'failed', resendable: false, discardable: true });
  await r.owner.retryUnknownRow('s', row.messageId, async () => ({ state: 'absent' as const, reason: 'native_input_absent' as const }));
  expect(r.dispatch).not.toHaveBeenCalled();
  // Letting it go settles its sources before the row (and the membership that held them back) is deleted.
  await r.owner.discardRow('s', row.messageId);
  expect(r.letGo).toHaveBeenCalledTimes(1);
  expect(r.letGo.mock.calls[0]![0].sources.map(source => source.row.id)).toEqual(['cloud-source']);
  expect(r.owner.read('s').pending.items).toEqual([]);
  await r.owner.signOut();
  const again = rig(); await again.owner.signIn('A');
  expect(again.owner.read('s').pending.items).toEqual([]);
  expect(again.dispatch).not.toHaveBeenCalled();
});


it('reconciles a dispatch that failed after its bytes left against the native receipt automatically, without dispatching a duplicate', async () => {
  const lookup = vi.fn<NativeInputLookup>(async () => ({ state: 'received', nativeReceiptId: 'native-received-before-failure' }));
  const r = rig(async () => true, lookup); await r.owner.signIn('A');
  r.dispatch.mockRejectedValueOnce(new Error('ACP connection closed'));
  const row = r.send('failure-received');
  await vi.waitFor(() => expect(lifeStore.row('s', row.seq).state).toBe('accepted'));
  expect(lookup).toHaveBeenCalledWith({ id: 'failure-received', text: 'failure-received' });
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  expect(r.teardown).toHaveBeenCalledTimes(1);
  expect(fixture.sqlite.prepare('SELECT native_receipt_id FROM session_pending WHERE seq = ?').get(row.seq))
    .toEqual({ native_receipt_id: 'native-received-before-failure' });
  await r.owner.signOut();
});

it.each(['native_input_absent', 'native_source_changed', 'native_record_incomplete', 'native_tail_does_not_cover_history'])(
  'a dispatch failure with %s remains durably unknown and never starts an automatic retry', async reason => {
    const lookup: NativeInputLookup = async () => reason === 'native_input_absent'
      ? { state: 'absent', reason } : { state: 'incomplete', reason };
    const r = rig(async () => true, lookup); await r.owner.signIn('A');
    r.dispatch.mockRejectedValueOnce(new Error('ACP connection closed'));
    const row = r.send('failure-unresolved');
    await vi.waitFor(() => expect(lifeStore.row('s', row.seq)).toMatchObject({ state: 'unknown', failure: { code: reason } }));
    await r.owner.quiescent('s');
    expect(r.dispatch).toHaveBeenCalledTimes(1);
    await r.owner.signOut();
    const restarted = rig(async () => true, lookup); await restarted.owner.signIn('A');
    await vi.waitFor(() => expect(lifeStore.row('s', row.seq).failure?.code).toBe(reason));
    expect(restarted.dispatch).not.toHaveBeenCalled();
    await restarted.owner.signOut();
  });

it('persists incomplete evidence and refuses even an explicit replay until history can be checked', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => ({ state: 'incomplete', reason: 'native_source_changed' })))
    .rejects.toThrow('native_source_changed');
  expect(lifeStore.row('s', seq)).toMatchObject({ state: 'unknown', failure: { code: 'native_source_changed' } });
  expect(r.dispatch).not.toHaveBeenCalled();
});

it('keeps the first observation when the same unresolved reason is checked again', async () => {
  const { seq } = interrupted();
  const r = rig();
  await r.owner.signIn('A');
  await r.owner.reconcileUnknownRows('s', async () => ({
    state: 'incomplete', reason: 'native_source_changed', detail: 'first observation',
  }));
  r.store.commit.mockClear();
  await r.owner.reconcileUnknownRows('s', async () => ({
    state: 'incomplete', reason: 'native_source_changed', detail: 'later observation',
  }));

  expect(r.store.commit).not.toHaveBeenCalled();
  expect(lifeStore.row('s', seq)).toMatchObject({
    state: 'unknown', failure: { code: 'native_source_changed', message: 'first observation' },
  });
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('preserves the original error when checking the native binding throws', async () => {
  const { seq } = interrupted();
  const r = rig();
  await r.owner.signIn('A');
  const fault = new Error('fixture binding lookup failed');
  const lookup: NativeInputLookup = Object.assign(
    async () => ({ state: 'received' as const, nativeReceiptId: 'fixture-receipt' }),
    { isCurrent: () => { throw fault; } },
  );

  await expect(r.owner.retryUnknownRow('s', 'interrupted', lookup, { allowConfirmation: true })).rejects.toBe(fault);
  expect(lifeStore.row('s', seq)).toMatchObject({
    state: 'unknown', failure: { code: 'native_lookup_failed', message: 'Error: fixture binding lookup failed' },
  });
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('holds a failed stage that awaits a person and reports the original failure', async () => {
  const r = rig();
  await r.owner.signIn('A');
  r.run.mockImplementationOnce(() => {
    throw Object.assign(new Error('fixture input required'), { awaitsPerson: true });
  });
  const first = r.send('first');
  await r.owner.quiescent('s');
  const second = r.send('second');
  await r.owner.quiescent('s');

  expect(r.owner.read('s')).toMatchObject({ kind: 'failed', hold: 'start-failed', failure: { at: 'identity', message: 'fixture input required' } });
  expect(r.failed.mock.calls[0]?.[1]).toMatchObject({ message: "Start stage 'identity' failed: fixture input required" });
  expect(r.run).toHaveBeenCalledTimes(1);
  expect(r.dispatch).not.toHaveBeenCalled();
  expect([first, second].map(row => lifeStore.row('s', row.seq).state)).toEqual(['queued', 'queued']);
  await r.owner.signOut();
});

it('cancels one of several messages held by a failed start and sends the others in order', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.run.mockImplementation(() => { throw Object.assign(new Error('cannot start'), { awaitsPerson: true }); });
  for (const id of ['first', 'second', 'third']) r.send(id);
  r.owner.enqueue({ sessionId: 's', messageId: 'commented', text: 'commented', kind: 'ordinary',
    delivery: { queue: true, annotations: [{ id: 'note' }] as never } });
  await r.owner.quiescent('s');
  const held = r.owner.read('s');
  // Only what is all words is offered back.
  expect(held.pending.items.map(row => [row.messageId, row.returnable === true]))
    .toEqual([['first', true], ['second', true], ['third', true], ['commented', false]]);
  expect(rowDelivery(held.pending.items[1]!, held.hold)).toEqual({ state: 'awaiting-choice', returnable: true });

  await r.owner.discardRow('s', 'second');
  expect(r.owner.read('s').pending.items.map(row => row.messageId)).toEqual(['first', 'third', 'commented']);
  // Asked again (its answer was lost), the host says it holds no such message.
  await expect(r.owner.discardRow('s', 'second')).rejects.toThrow('holds no pending row');
  expect(r.dispatch).not.toHaveBeenCalled();

  r.run.mockReset(); r.owner.start('s', 'retry'); await r.owner.quiescent('s'); r.idle(); await r.owner.quiescent('s');
  expect(r.dispatch.mock.calls.map(call => call[1].message.id)).toEqual(['first', 'third', 'commented']);
  await r.owner.signOut();
});

it('refuses to cancel a message already on its way to the agent', async () => {
  const r = rig(); await r.owner.signIn('A');
  let taken!: () => void;
  r.dispatch.mockImplementationOnce(() => new Promise(resolve => { taken = () => resolve({ result: 'accepted', nativeReceiptId: 'native' }); }));
  r.send('going');
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(r.owner.read('s').pending.items[0]).toMatchObject({ state: 'dispatching' });
  expect(r.owner.read('s').pending.items[0]).not.toHaveProperty('returnable');
  await expect(r.owner.discardRow('s', 'going')).rejects.toThrow();
  taken(); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  await r.owner.signOut();
});

it('retries one channel loss and records a rejection on the next loss of the same row', async () => {
  const r = rig();
  await r.owner.signIn('A');
  const cause = { name: 'FixtureLoss', message: 'fixture channel lost' };
  r.dispatch.mockResolvedValue({ result: 'channel-lost', cause });
  const { seq } = r.send('lost-input');
  await r.owner.quiescent('s');

  expect(r.dispatch.mock.calls.map(call => call[1].seq)).toEqual([seq, seq]);
  expect(r.teardown).toHaveBeenCalledTimes(1);
  expect(lifeStore.row('s', seq)).toMatchObject({ state: 'failed', failure: cause });
  await r.owner.signOut();
});

it('a connection changed again while the session restarts restarts it once more, and the row still goes', async () => {
  const r = rig();
  await r.owner.signIn('A');
  const changed = { result: 'channel-lost' as const, cause: { name: 'ConnectionChanged', message: 'The model connection changed' } };
  r.dispatch.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
  const { seq } = r.send('after-two-changes');
  await r.owner.quiescent('s');

  expect(r.dispatch.mock.calls.map(call => call[1].seq)).toEqual([seq, seq, seq]);
  expect(r.teardown).toHaveBeenCalledTimes(2);
  expect(lifeStore.row('s', seq)).toMatchObject({ state: 'accepted' });
  await r.owner.signOut();
});

it('a restart for a changed connection neither uses nor forgets the one redelivery of a lost channel', async () => {
  const r = rig();
  await r.owner.signIn('A');
  const changed = { result: 'channel-lost' as const, cause: { name: 'ConnectionChanged', message: 'The model connection changed' } };
  const cause = { name: 'FixtureLoss', message: 'fixture channel lost' };
  const lost = { result: 'channel-lost' as const, cause };
  r.dispatch.mockResolvedValueOnce(changed).mockResolvedValueOnce(lost);
  const redelivered = r.send('changed-then-lost');
  await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(3);
  expect(lifeStore.row('s', redelivered.seq)).toMatchObject({ state: 'accepted' });

  r.dispatch.mockClear().mockResolvedValueOnce(lost).mockResolvedValueOnce(changed).mockResolvedValueOnce(lost);
  const failed = r.send('lost-changed-lost');
  await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(3);
  expect(lifeStore.row('s', failed.seq)).toMatchObject({ state: 'failed', failure: cause });
  await r.owner.signOut();
});

const uncovered: NativeInputLookup = async () => ({ state: 'incomplete', reason: 'native_tail_does_not_cover_history' });
async function consent(r: ReturnType<typeof rig>, lookup = uncovered) {
  const result = await r.owner.retryUnknownRow('s', 'interrupted', lookup, { allowConfirmation: true });
  expect(result).toMatchObject({ kind: 'confirmation-required', reason: 'native_tail_does_not_cover_history' });
  if (result.kind !== 'confirmation-required') throw new Error('Missing resend confirmation');
  return result.confirmation;
}

it('an actual old native input outside 64 KiB stays unknown automatically and resends only after consent', async () => {
  const { seq } = interrupted();
  const directory = await mkdtemp(join(tmpdir(), 'gugu-old-native-input-'));
  const path = join(directory, 'rollout-fixture-native-session.jsonl');
  const metadata = JSON.stringify({ type: 'session_meta', payload: { id: 'native-session' } });
  const original = JSON.stringify({ type: 'response_item', payload: { id: 'interrupted', type: 'message', role: 'user', content: [{ type: 'input_text', text: 'original envelope' }] } });
  const newer = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'x'.repeat(24 * 1024) } });
  await writeFile(path, [metadata, original, ...Array<string>(5).fill(newer)].join('\n') + '\n');
  const lookup: NativeInputLookup = async input => (await readNativeInputTail({ harness: 'codex', providerSessionId: 'native-session', roots: [] }, { path })).find(input);
  const r = rig();
  try {
    await r.owner.signIn('A');
    await r.owner.reconcileUnknownRows('s', lookup);
    expect(lifeStore.row('s', seq)).toMatchObject({ state: 'unknown', failure: { code: 'native_tail_does_not_cover_history' } });
    const confirmation = await consent(r, lookup);
    expect(r.run).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
    await r.owner.retryUnknownRow('s', 'interrupted', lookup, { confirmation });
    await r.owner.quiescent('s');
    expect(r.dispatch).toHaveBeenCalledTimes(1);
    expect(lifeStore.row('s', seq)).toMatchObject({ state: 'accepted', message: { id: 'interrupted', text: 'original envelope' } });
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id='s'").get()).toEqual({ n: 1 });
  } finally { await r.owner.signOut(); await rm(directory, { recursive: true, force: true }); }
});

it('rechecks after consent and accepts a newly recorded echo without dispatch', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r);
  const lookup = vi.fn(async () => ({ state: 'received' as const, nativeReceiptId: 'late-native' }));
  await r.owner.retryUnknownRow('s', 'interrupted', lookup, { confirmation });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lifeStore.row('s', seq).state).toBe('accepted'); expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it.each(['stop', 'account', 'binding', 'other-row'] as const)('consent cannot cross %s', async change => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  let current = true;
  const lookup: NativeInputLookup = Object.assign(async () => uncovered({ id: '', text: '' }), { isCurrent: () => current });
  const confirmation = await consent(r, lookup);
  if (change === 'stop') await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  if (change === 'account') { await r.owner.signOut(); await r.owner.signIn('B'); }
  if (change === 'binding') current = false;
  await expect(r.owner.retryUnknownRow('s', change === 'other-row' ? 'other' : 'interrupted', uncovered, { confirmation })).rejects.toThrow();
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('a stop during the post-confirmation lookup cannot dispatch even with a positive echo', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r);
  const lookup = Promise.withResolvers<NativeInputEvidence>();
  const entered = Promise.withResolvers<void>();
  const retry = r.owner.retryUnknownRow('s', 'interrupted', () => { entered.resolve(); return lookup.promise; }, { confirmation });
  const rejected = expect(retry).rejects.toThrow('changed');
  await entered.promise;
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  lookup.resolve({ state: 'received', nativeReceiptId: 'late' });
  await rejected;
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('a changed native binding never offers a way to bypass it with consent', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  await expect(r.owner.retryUnknownRow('s', 'interrupted', async () => ({
    state: 'incomplete', reason: 'native_session_changed',
  }), { allowConfirmation: true })).rejects.toThrow('native_session_changed');
  expect(r.dispatch).not.toHaveBeenCalled(); await r.owner.signOut();
});

it('consent is one-use even when the same confirmation is submitted concurrently', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r);
  const outcomes = await Promise.allSettled([1, 2].map(() => r.owner.retryUnknownRow('s', 'interrupted', uncovered, { confirmation })));
  expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
  await r.owner.quiescent('s'); expect(r.dispatch).toHaveBeenCalledTimes(1);
  await r.owner.signOut();
});

it('discarding a row while confirmation is open cannot resurrect it', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r); r.owner.discardRow('s', 'interrupted');
  await r.owner.retryUnknownRow('s', 'interrupted', uncovered, { confirmation });
  expect(lifeStore.unaccepted('s')).toEqual([]); expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('native IO failure keeps its actual detail and automatic reconciliation never gains consent', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  const lookup: NativeInputLookup = async () => { throw new Error('EACCES: native fixture is unreadable'); };
  await r.owner.reconcileUnknownRows('s', lookup);
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
  expect(await r.owner.retryUnknownRow('s', 'interrupted', lookup, { allowConfirmation: true })).toMatchObject({
    kind: 'confirmation-required', reason: 'native_lookup_failed', detail: 'Error: EACCES: native fixture is unreadable',
  });
  expect(r.dispatch).not.toHaveBeenCalled(); await r.owner.signOut();
});

it('a concurrent discard during native lookup cannot resurrect the original input', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  const lookup = Promise.withResolvers<NativeInputEvidence>();
  const entered = Promise.withResolvers<void>();
  const reconcile = r.owner.reconcileUnknownRows('s', () => { entered.resolve(); return lookup.promise; });
  await entered.promise;
  r.owner.discardRow('s', 'interrupted');
  lookup.resolve({ state: 'received', nativeReceiptId: 'late' });
  await reconcile;
  expect(r.owner.read('s').pending.items).toEqual([]);
  expect(r.dispatch).not.toHaveBeenCalled();
});

it.each([true, false])('reconciles a real native file after a dispatch failure with received=%s and an empty stored projection', async received => {
  const directory = await mkdtemp(join(tmpdir(), 'gugu-native-receipt-'));
  const path = join(directory, 'rollout-fixture-native-session.jsonl');
  const text = renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
    messageId: 'msg:failure-source', at: 'now', content: 'original task' });
  const metadata = JSON.stringify({ type: 'session_meta', payload: { id: 'native-session' } }) + '\n';
  const recorded = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n';
  await writeFile(path, metadata);
  const lookup: NativeInputLookup = async input => (await readNativeInputTail({ harness: 'codex', providerSessionId: 'native-session', roots: [] }, { path })).find(input);
  const r = rig(async () => true, lookup);
  try {
    await r.owner.signIn('A');
    r.dispatch.mockImplementationOnce(async () => {
      if (received) await writeFile(path, metadata + recorded);
      throw new Error('ACP connection closed');
    });
    const row = r.owner.enqueue({ sessionId: 's', messageId: 'host-failure-input', text, kind: 'session-direct' });
    await vi.waitFor(() => expect(lifeStore.row('s', row.seq)).toMatchObject(received
      ? { state: 'accepted' } : { state: 'unknown', failure: { code: 'native_input_absent' } }));
    expect(r.dispatch).toHaveBeenCalledTimes(1);
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id = 's'").get()).toEqual({ n: 1 });
  } finally { await r.owner.signOut(); await rm(directory, { recursive: true, force: true }); }
});
// Covers both the final await for one input and the interval between inputs sharing a native tail.
it.each([2, 3])('native binding change at ownership check %i cannot settle stale evidence', async changeCheck => {
  const directory = await mkdtemp(join(tmpdir(), 'gugu-review-native-binding-'));
  const path = join(directory, 'rollout-fixture-native-session.jsonl');
  mocks.nativePath = path;
  fixture.sqlite.prepare("UPDATE sessions SET provider = 'codex', provider_session_id = 'native-session' WHERE id = 's'").run();
  const messages = ['first', 'second'].map(id => ({ id, text: renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender', messageId: `msg:${id}`, at: 'now', content: 'task' }) }));
  const seqs = messages.map(({ id, text }) => {
    const seq = lifeStore.enqueue({ sessionId: 's', messageId: id, text, kind: 'session-direct' }).seq;
    lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'dispatching', attempt: 1 as never } }]);
    return seq;
  });
  await writeFile(path, [JSON.stringify({ type: 'session_meta', payload: { id: 'native-session' } }), ...messages.map(({ text }) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }))].join('\n')+'\n');
  let checks = 0;
  let reconciling = false;
  const r = rig(async () => {
    if (reconciling && ++checks === changeCheck) fixture.sqlite.prepare("UPDATE sessions SET provider_session_id = 'replacement' WHERE id = 's'").run();
    return true;
  });
  try {
    await r.owner.signIn('A'); reconciling = true;
    await r.owner.reconcileUnknownRows('s', nativePendingInputLookup('s'));
    expect(lifeStore.row('s', seqs[0]!).state).toBe(changeCheck === 2 ? 'unknown' : 'accepted');
    expect(fixture.sqlite.prepare("SELECT provider_session_id AS id FROM sessions WHERE id='s'").get()).toEqual({ id: 'replacement' });
    expect(lifeStore.row('s', seqs[1]!).state).toBe('unknown');
    expect(lifeStore.row('s', seqs[1]!)).toMatchObject({ state: 'unknown', failure: { code: 'native_session_changed' } });
    expect(r.dispatch).not.toHaveBeenCalled();
  } finally { await r.owner.signOut(); await rm(directory, { recursive: true, force: true }); }
});
