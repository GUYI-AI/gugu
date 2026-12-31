import Database from 'better-sqlite3';
import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import { inputEcho } from '@gugu/core/local/agent/deliveryIdentity';
import type { HeardInput, HearInput } from '@gugu/session-core/session-record';
import type { LegAdapter, PendingRow } from './session-life-adapter';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { lifeStore } from './session-pending';
import { lifeInserts, rowDelivery } from '@shared/core/sessions/session-life';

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
type Hear = (sessionId: string, inputs: readonly HearInput[]) => Promise<HeardInput[]>;
const nothing: Hear = async () => [];
/** A turn shows every input asked about, by the host's own copy alone. */
const drawnOnly: Hear = async (_sessionId, inputs) => inputs.map(input => ({ id: input.id, turn: 't1', nativeReceiptId: null }));
const standing = (r: ReturnType<typeof rig>) => r.owner.read('s').pending.items.map(row => row.inHistory);
/** The agent's own record holds every input asked about. */
const recorded: Hear = async (_sessionId, inputs) => inputs.map(input => ({ id: input.id, turn: 'turn', nativeReceiptId: `native-${input.id}` }));
function rig(ownedBy = async () => true, first: Hear = nothing) {
  const hear = vi.fn<Hear>(first);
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
    forks: () => [], parentOf: () => null, ownedBy,
    hear,
    markRead: async () => {}, letGo, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed, now: Date.now });
  return { owner, hear, store, failed, run, dispatch, teardown, letGo, exit: () => exit!({ cause: { name: 'Exit', message: 'gone' }, code: 1, signal: null }),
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
});


function interrupted(id = 'interrupted') {
  const input = { sessionId: 's', messageId: id, text: 'original envelope', kind: 'session-direct' as const };
  const seq = lifeStore.enqueue(input).seq;
  lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'dispatching', attempt: 1 as never } }]);
  return { input, seq };
}

/** The person's resend, confirmed in the dialog it asks for. */
async function resend(r: ReturnType<typeof rig>, id = 'interrupted') {
  const asked = await r.owner.retryUnknownRow('s', id, { allowConfirmation: true });
  if (asked.kind === 'done') return;
  await r.owner.retryUnknownRow('s', id, { allowConfirmation: true, confirmation: asked.confirmation });
}

it('restart claims unknown without dispatch; what the agent recorded settles it without starting', async () => {
  const { seq } = interrupted(); const r = rig(undefined, recorded); await r.owner.signIn('A');
  await vi.waitFor(() => expect(lifeStore.row('s', seq).state).toBe('accepted'));
  expect(r.hear.mock.calls).toEqual([['s', [{ id: 'interrupted', text: 'original envelope', sentAt: expect.any(Number) }]]]);
  expect(r.run).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
});

it('a missing echo stays unknown across opening; only a confirmed resend dispatches the original row once', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  await r.owner.hear('s');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
  await resend(r);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(lifeStore.row('s', seq).message).toMatchObject({ id: 'interrupted', text: 'original envelope' });
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id='s'").get()).toEqual({ n: 1 });
});

it('looks in the history on click: a newly recorded input is accepted without a second dispatch', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
  r.hear.mockImplementation(recorded);
  expect(await r.owner.retryUnknownRow('s', 'interrupted')).toEqual({ kind: 'done' });
  expect(lifeStore.row('s', seq).state).toBe('accepted'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('a caller that cannot confirm never resends an unknown input, history readable or not', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
  await expect(r.owner.retryUnknownRow('s', 'interrupted')).rejects.toThrow('native_input_absent');
  r.hear.mockRejectedValue(new Error('history unavailable'));
  await expect(r.owner.retryUnknownRow('s', 'interrupted')).rejects.toThrow('history unavailable');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('rejects a foreign account and never clears an archived session hold', async () => {
  const { seq } = interrupted(); let own = true; const r = rig(async () => own); await r.owner.signIn('A');
  own = false;
  await expect(resend(r)).rejects.toThrow('account cannot');
  own = true; await r.owner.interrupt('s', { k: 'interrupt', reason: 'archive' });
  await expect(resend(r)).rejects.toThrow('cannot resend');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});

it('a fresh explicit resend after the stop is allowed without replaying a second copy', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await resend(r);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
});

// @@@one-echo-judgement: concluded where the row is written, and there once.
it('what the history is read to hold later settles the row by itself: the agent\'s record accepts it, the journal alone only says where it is drawn', async () => {
  const native = interrupted('0123456789abcdef-native'), drawn = interrupted('0123456789abcdef-drawn'), other = interrupted('0123456789abcdef-other');
  const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
  expect(r.owner.read('s').pending.items).toHaveLength(3);
  r.hear.mockClear();
  r.owner.said('s', [
    { id: 'turn:message:0123456789abcdef-native', turn: 't1', native: true },
    { ...inputEcho({ id: '0123456789abcdef-drawn', text: 'original envelope' }), turn: 't2', native: false },
    { id: 'unrelated', turn: 't3', native: true },
  ]);
  expect(lifeStore.row('s', native.seq)).toMatchObject({ state: 'accepted' });
  expect(lifeStore.row('s', drawn.seq)).toMatchObject({ state: 'unknown' });
  expect(lifeStore.row('s', other.seq)).toMatchObject({ state: 'unknown' });
  // Both still wait for the person, one of them drawn by the turn that shows it.
  expect(r.owner.read('s').pending.items).toMatchObject([
    { messageId: '0123456789abcdef-drawn', state: 'unknown', inHistory: 'shown', resendable: true, discardable: true },
    { messageId: '0123456789abcdef-other', state: 'unknown', resendable: true, discardable: true }]);
  expect(standing(r)).toEqual(['shown', undefined]);
  // A reading of the history, not a fact of the row: the next host asks again.
  const next = rig(); await next.owner.signIn('A'); await next.owner.hear('s');
  expect(standing(next)).toEqual([undefined, undefined]);
  expect(next.hear.mock.calls.map(call => call[1].map(input => input.id))).toEqual([['0123456789abcdef-drawn', '0123456789abcdef-other']]);
  // The agent's record says so after the journal did.
  next.owner.said('s', [{ id: '0123456789abcdef-drawn', turn: 't2', native: true }]);
  expect(lifeStore.row('s', drawn.seq).state).toBe('accepted');
  expect(r.hear).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled(); expect(next.dispatch).not.toHaveBeenCalled();
});

it('an answer lost before it was written is found again when the session opens', async () => {
  const { seq } = interrupted(); const r = rig(undefined, recorded);
  r.store.commit.mockImplementationOnce(() => { throw new Error('the host went away'); });
  await r.owner.signIn('A'); await r.owner.quiescent('s');
  await vi.waitFor(() => expect(r.failed).toHaveBeenCalledTimes(1));
  expect(lifeStore.row('s', seq).state).toBe('unknown');
  const next = rig(undefined, recorded); await next.owner.signIn('A');
  await next.owner.hear('s');
  expect(lifeStore.row('s', seq).state).toBe('accepted'); expect(next.dispatch).not.toHaveBeenCalled();
});

it('a journal-only echo still asks before an unknown input is sent again, and the resent row is asked about anew', async () => {
  const { seq } = interrupted(); const r = rig(undefined, drawnOnly);
  await r.owner.signIn('A'); await r.owner.hear('s');
  expect(standing(r)).toEqual(['shown']);
  expect(await r.owner.retryUnknownRow('s', 'interrupted', { allowConfirmation: true })).toMatchObject({ kind: 'confirmation-required', reason: 'native_input_absent' });
  await resend(r);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(lifeStore.row('s', seq).state).toBe('accepted');
});

it('a journal-only echo can be let go, and never comes back', async () => {
  interrupted(); const r = rig(undefined, drawnOnly); await r.owner.signIn('A'); await r.owner.historyOpened('s');
  expect(standing(r)).toEqual(['shown']);
  await r.owner.discardRow('s', 'interrupted');
  expect(r.owner.read('s').pending.items).toEqual([]);
});

// Until it is known whether the history shows a row, drawing it beside that history may draw it twice.
it.each([['shows it', drawnOnly, 'shown'], ['does not show it', nothing, undefined],
  ['cannot be read', (async () => { throw new Error('unreadable'); }) as Hear, undefined]] as const)(
  'a row waits, from the moment the history opens, until it was looked through: the history %s', async (_name, answer, after) => {
    interrupted(); const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
    const read = Promise.withResolvers<void>();
    r.hear.mockImplementation(async (...asked) => { await read.promise; return answer(...asked); });
    const opened = r.owner.historyOpened('s');
    expect(standing(r)).toEqual(['unread']);
    expect(lifeInserts(r.owner.read('s'))).toMatchObject([{ id: 'interrupted', inHistory: 'unread' }]);
    read.resolve(); await opened;
    expect(standing(r)).toEqual([after]);
  });

it('a message whose turn a revert took back is drawn on its own again', async () => {
  interrupted('0123456789abcdef-back'); const r = rig(undefined, drawnOnly); await r.owner.signIn('A'); await r.owner.historyOpened('s');
  expect(standing(r)).toEqual(['shown']);
  r.hear.mockImplementation(nothing);
  r.owner.said('s', [], [{ ...inputEcho({ id: '0123456789abcdef-back', text: 'original envelope' }), turn: 't1', native: false }]);
  await r.owner.hear('s');
  expect(standing(r)).toEqual([undefined]);
});

it('a history read anew takes back what the one before it said, an answer of that one still on its way too', async () => {
  interrupted(); const r = rig(undefined, drawnOnly); await r.owner.signIn('A'); await r.owner.historyOpened('s');
  expect(standing(r)).toEqual(['shown']);
  const old = Promise.withResolvers<void>();
  r.hear.mockImplementationOnce(async (...asked) => { await old.promise; return drawnOnly(...asked); }).mockImplementation(nothing);
  void r.owner.historyOpened('s');
  const again = r.owner.historyOpened('s');
  old.resolve(); await again;
  expect(standing(r)).toEqual([undefined]);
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
  await r.owner.hear('s'); r.hear.mockClear();
  await Promise.all([r.owner.retryUnknownRow('s', 'refused'), r.owner.retryUnknownRow('s', 'refused')]);
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  await r.owner.quiescent('s');
  expect(r.hear).not.toHaveBeenCalled();
  expect(lifeStore.row('s', seq).state).toBe('accepted');
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id='s'").get()).toEqual({ n: 1 });
});

it.each(['failed', 'unknown'])('a %s row a person resends is timed from the resend', async state => {
  const seq = state === 'failed' ? refused('late') : interrupted().seq; const r = rig(); await r.owner.signIn('A');
  fixture.sqlite.prepare('UPDATE session_pending SET enqueued_at=? WHERE seq=?').run('2026-01-01T00:00:00.000Z', seq);
  const before = Date.now();
  await resend(r, state === 'failed' ? 'late' : 'interrupted');
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
  expect(r.dispatch.mock.calls[0]![1].sentAt).toBeGreaterThanOrEqual(before);
});

it('discarding a failed or unknown row removes it and its message for good', async () => {
  refused(); interrupted(); const r = rig(); await r.owner.signIn('A');
  expect(r.owner.read('s').pending.items.map(row => row.state)).toEqual(['failed', 'unknown']);
  r.owner.discardRow('s', 'refused'); r.owner.discardRow('s', 'interrupted');
  expect(r.owner.read('s').pending.items).toEqual([]);
  expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM messages WHERE id IN ('refused','interrupted')").get()).toEqual({ n: 0 });
  const again = rig(); await again.owner.signIn('A');
  expect(again.owner.read('s').pending.items).toEqual([]);
  expect(again.dispatch).not.toHaveBeenCalled();
});

it('a failed inbox batch is not resent (its sources were told) but can be let go', async () => {
  refused('batch', 'inbox-batch'); const r = rig(); await r.owner.signIn('A');
  const row = r.owner.read('s').pending.items[0]!;
  expect(row).toMatchObject({ state: 'failed', resendable: false, discardable: true });
  await r.owner.retryUnknownRow('s', row.messageId);
  expect(r.dispatch).not.toHaveBeenCalled();
  // Letting it go settles its sources before the row (and the membership that held them back) is deleted.
  await r.owner.discardRow('s', row.messageId);
  expect(r.letGo).toHaveBeenCalledTimes(1);
  expect(r.letGo.mock.calls[0]![0].sources.map(source => source.row.id)).toEqual(['cloud-source']);
  expect(r.owner.read('s').pending.items).toEqual([]);
  const again = rig(); await again.owner.signIn('A');
  expect(again.owner.read('s').pending.items).toEqual([]);
  expect(again.dispatch).not.toHaveBeenCalled();
});


it('a dispatch that failed after its bytes left is settled by the native receipt automatically, without a duplicate', async () => {
  const r = rig(undefined, recorded); await r.owner.signIn('A');
  r.dispatch.mockRejectedValueOnce(new Error('ACP connection closed'));
  const row = r.send('failure-received');
  await vi.waitFor(() => expect(lifeStore.row('s', row.seq).state).toBe('accepted'));
  expect(r.hear.mock.calls.map(call => call[1].map(input => input.id))).toEqual([['failure-received']]);
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  expect(r.teardown).toHaveBeenCalledTimes(1);
  expect(fixture.sqlite.prepare('SELECT native_receipt_id FROM session_pending WHERE seq = ?').get(row.seq))
    .toEqual({ native_receipt_id: 'native-failure-received' });
});

it.each([['not found', nothing], ['unreadable', (async () => { throw new Error('native_source_changed'); }) as Hear]] as const)(
  'a dispatch failure whose echo is %s remains durably unknown and never starts an automatic retry', async (_name, hear) => {
    const r = rig(undefined, hear); await r.owner.signIn('A');
    r.dispatch.mockRejectedValueOnce(new Error('ACP connection closed'));
    const row = r.send('failure-unresolved');
    await vi.waitFor(() => expect(r.hear).toHaveBeenCalledTimes(1));
    await r.owner.quiescent('s'); await r.owner.hear('s');
    expect(lifeStore.row('s', row.seq).state).toBe('unknown');
    expect(r.dispatch).toHaveBeenCalledTimes(1);
    const restarted = rig(undefined, hear); await restarted.owner.signIn('A'); await restarted.owner.hear('s');
    expect(lifeStore.row('s', row.seq).state).toBe('unknown');
    expect(restarted.dispatch).not.toHaveBeenCalled();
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
});

async function consent(r: ReturnType<typeof rig>) {
  const result = await r.owner.retryUnknownRow('s', 'interrupted', { allowConfirmation: true });
  expect(result).toMatchObject({ kind: 'confirmation-required', reason: 'native_input_absent' });
  if (result.kind !== 'confirmation-required') throw new Error('Missing resend confirmation');
  return result.confirmation;
}

it('looks again after consent and accepts a newly recorded echo without dispatch', async () => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
  const confirmation = await consent(r);
  r.hear.mockClear().mockImplementation(recorded);
  await r.owner.retryUnknownRow('s', 'interrupted', { confirmation });
  expect(r.hear).toHaveBeenCalledTimes(1);
  expect(lifeStore.row('s', seq).state).toBe('accepted'); expect(r.dispatch).not.toHaveBeenCalled();
});

it.each(['stop', 'other-row'] as const)('consent cannot cross %s', async change => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r);
  if (change === 'stop') await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await expect(r.owner.retryUnknownRow('s', change === 'other-row' ? 'other' : 'interrupted', { confirmation })).rejects.toThrow('expired');
  expect(lifeStore.row('s', seq).state).toBe('unknown'); expect(r.dispatch).not.toHaveBeenCalled();
});

it.each(['before', 'after'] as const)('a stop while the history is read %s the confirmation wins over the resend', async when => {
  const { seq } = interrupted(); const r = rig(); await r.owner.signIn('A'); await r.owner.hear('s');
  const options = when === 'after' ? { confirmation: await consent(r) } : { allowConfirmation: true as const };
  const answer = Promise.withResolvers<HeardInput[]>();
  const entered = Promise.withResolvers<void>();
  r.hear.mockImplementationOnce(() => { entered.resolve(); return answer.promise; });
  const rejected = expect(r.owner.retryUnknownRow('s', 'interrupted', options)).rejects.toThrow('session changed');
  await entered.promise;
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  answer.resolve([{ id: 'interrupted', turn: 't', nativeReceiptId: 'late' }]);
  await rejected;
  expect(lifeStore.row('s', seq).state).toBe('unknown');
  expect(r.owner.read('s')).toMatchObject({ kind: 'dormant', hold: 'user-stop' });
  expect(r.run).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
});

it('consent is one-use even when the same confirmation is submitted concurrently', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r);
  const outcomes = await Promise.allSettled([1, 2].map(() => r.owner.retryUnknownRow('s', 'interrupted', { confirmation })));
  expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
  await r.owner.quiescent('s'); expect(r.dispatch).toHaveBeenCalledTimes(1);
});

it('discarding a row while confirmation is open cannot resurrect it', async () => {
  interrupted(); const r = rig(); await r.owner.signIn('A');
  const confirmation = await consent(r); await r.owner.discardRow('s', 'interrupted');
  await r.owner.retryUnknownRow('s', 'interrupted', { confirmation });
  expect(lifeStore.unaccepted('s')).toEqual([]); expect(r.dispatch).not.toHaveBeenCalled();
});

it('an unreadable history keeps its actual detail in the confirmation, and a confirmed resend goes though it still cannot be read', async () => {
  const { seq } = interrupted(); const r = rig(undefined, async () => { throw new Error('EACCES: native fixture is unreadable'); }); await r.owner.signIn('A');
  await r.owner.hear('s');
  expect(lifeStore.row('s', seq).state).toBe('unknown');
  const asked = await r.owner.retryUnknownRow('s', 'interrupted', { allowConfirmation: true });
  expect(asked).toMatchObject({ kind: 'confirmation-required', reason: 'native_lookup_failed', detail: 'Error: EACCES: native fixture is unreadable' });
  expect(r.dispatch).not.toHaveBeenCalled();
  if (asked.kind === 'confirmation-required') await r.owner.retryUnknownRow('s', 'interrupted', { confirmation: asked.confirmation });
  await vi.waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
});

it('a row discarded while the history is read is not resurrected by the answer', async () => {
  interrupted(); const r = rig();
  const answer = Promise.withResolvers<HeardInput[]>();
  const entered = Promise.withResolvers<void>();
  r.hear.mockImplementationOnce(() => { entered.resolve(); return answer.promise; });
  await r.owner.signIn('A');
  await entered.promise;
  await r.owner.discardRow('s', 'interrupted');
  answer.resolve([{ id: 'interrupted', turn: 't', nativeReceiptId: 'late' }]);
  await r.owner.hear('s');
  expect(r.owner.read('s').pending.items).toEqual([]);
  expect(r.dispatch).not.toHaveBeenCalled();
});
