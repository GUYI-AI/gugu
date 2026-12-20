import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import { START_RETRIES } from '@gugu/core/local/session-life/step';
import { displayStatus } from '@shared/core/sessions/session-life';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { LegAdapter } from './session-life-adapter';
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

/** `platform` is the model-access stage: it answers as the test says (refuse, hang, or pass). */
function rig(timing: 'next-tool-call' | 'idle-only' = 'next-tool-call', ownedBy = async () => true) {
  let platform: () => Promise<void> = async () => {};
  let workspace: () => Promise<void> = async () => {};
  const dispatch = vi.fn<LegAdapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'native' }));
  const teardown = vi.fn<LegAdapter['teardown']>(async () => {});
  let agent: (busy: boolean) => void = () => {};
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing,
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        if (at === 'platform') await platform();
        if (at === 'workspace') await workspace();
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing }) as StageOut[K];
      }, dispatch, teardown,
      onExit: () => () => {}, onAgent: (_have, cb) => { agent = cb; return () => {}; } }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  return { owner, dispatch, teardown, idle: () => agent(false), platform: (next: () => Promise<void>) => { platform = next; },
    workspace: (next: () => Promise<void>) => { workspace = next; },
    send: (id: string) => owner.enqueue({ sessionId: 's', messageId: id, text: id, kind: 'ordinary' }) };
}

it('waits for initial account restoration before recovering a queued schedule', async () => {
  const r = rig();
  const row = lifeStore.enqueue({ sessionId: 's', messageId: 'boot-schedule', text: 'pending schedule', kind: 'session-direct' });
  expect(r.owner.recoverQueuedDelivery('s', 'boot-schedule', false)).toEqual({ state: 'waiting' });
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signIn('A'); await r.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(r.dispatch).toHaveBeenCalledOnce();
  await r.owner.signOut();
});

it('waits through account hydration but keeps a completed sign-out blocked', async () => {
  const ownership = Promise.withResolvers<boolean>();
  const checked = Promise.withResolvers<void>();
  const r = rig('next-tool-call', () => { checked.resolve(); return ownership.promise; });
  lifeStore.enqueue({ sessionId: 's', messageId: 'hydrating-schedule', text: 'pending schedule', kind: 'session-direct' });
  const signingIn = r.owner.signIn('A');
  await checked.promise;
  expect(r.owner.recoverQueuedDelivery('s', 'hydrating-schedule', false)).toEqual({ state: 'waiting' });
  expect(r.dispatch).not.toHaveBeenCalled();
  ownership.resolve(true); await signingIn; await r.owner.quiescent('s');
  await r.owner.signOut();
  lifeStore.enqueue({ sessionId: 's', messageId: 'signed-out-schedule', text: 'leave pending', kind: 'session-direct' });
  await vi.waitFor(() => expect(r.owner.recoverQueuedDelivery('s', 'signed-out-schedule', true))
    .toEqual({ state: 'blocked', cause: 'The session is signed out' }));
  expect(r.dispatch).toHaveBeenCalledOnce();
});

it('starts a session the outage failed once the backend is back, after clearing its issue backoff, and only that one', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.platform(async () => { throw new Error('gugu-models:unreachable'); });
  const row = r.send('during-outage');
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('failed');
  expect(r.dispatch).not.toHaveBeenCalled();

  r.platform(async () => {});
  // Its workspace mounting (the task page opened) is not what it failed for: that starts nothing.
  expect(r.owner.startAfterRepair('s', 'workspace')).toBe(false);
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('failed');
  expect(r.dispatch).not.toHaveBeenCalled();
  const cleared: string[] = [];
  expect(r.owner.startAfterOutage(id => cleared.push(id))).toEqual(['s']);
  expect(cleared).toEqual(['s']);
  await r.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  // A running session is not started again.
  expect(r.owner.startAfterOutage(() => {})).toEqual([]);
  await r.owner.signOut();
});

it('starts a session again once the workspace its start failed for mounts, and for no other failure', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.workspace(async () => { throw new Error('ENOENT'); });
  const row = r.send('first-message');
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('failed');
  // The same message queued again starts nothing (the page's retry admits its creation turns again).
  r.send('first-message');
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('failed');

  r.workspace(async () => {});
  expect(r.owner.startAfterRepair('s', 'platform')).toBe(false);
  expect(r.owner.startAfterRepair('s', 'workspace')).toBe(true);
  await r.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  // Mounted again while it runs (the page opened once more): nothing starts.
  expect(r.owner.startAfterRepair('s', 'workspace')).toBe(false);
  await r.owner.signOut();
});

it('a stop while the model-access stage never answers settles at once; a late answer is torn down', async () => {
  const r = rig(); await r.owner.signIn('A');
  let answer!: () => void;
  r.platform(() => new Promise<void>(resolve => { answer = resolve; }));
  r.send('stuck');
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('platform'));
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('dormant');
  const teardowns = r.teardown.mock.calls.length;
  answer();
  await vi.waitFor(() => expect(r.teardown.mock.calls.length).toBe(teardowns + 1));
  expect(r.teardown.mock.calls.at(-1)![0]).toHaveProperty('platform');
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('recovers one scheduled queued identity after a start failure without changing duplicate-enqueue semantics', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.platform(async () => { throw new Error('transient startup unavailable'); });
  const row = r.send('scheduled-stable');
  await r.owner.quiescent('s');
  r.send('scheduled-stable');
  await r.owner.quiescent('s');
  expect(r.owner.read('s').kind).toBe('failed');
  expect(r.owner.recoverQueuedDelivery('s', 'different-message', true)).toEqual({ state: 'waiting' });
  expect(r.owner.recoverQueuedDelivery('s', 'scheduled-stable', false))
    .toEqual({ state: 'needed', cause: 'transient startup unavailable' });
  r.platform(async () => {});
  expect(r.owner.recoverQueuedDelivery('s', 'scheduled-stable', true))
    .toEqual({ state: 'started', cause: 'transient startup unavailable' });
  expect(r.owner.recoverQueuedDelivery('s', 'scheduled-stable', true)).toEqual({ state: 'waiting' });
  await r.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('accepted');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  expect(r.dispatch.mock.calls[0]![1].message.id).toBe('scheduled-stable');
  r.send('scheduled-stable');
  expect(r.owner.recoverQueuedDelivery('s', 'scheduled-stable', true)).toEqual({ state: 'waiting' });
  await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  await r.owner.signOut();
});

it('does not restart a scheduled input after an unknown ACK outcome', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.dispatch.mockRejectedValueOnce(new Error('ACK lost after dispatch'));
  const row = r.send('unknown-ack');
  await r.owner.quiescent('s');
  expect(lifeStore.row('s', row.seq).state).toBe('unknown');
  r.send('unknown-ack');
  expect(r.owner.recoverQueuedDelivery('s', 'unknown-ack', true)).toEqual({ state: 'waiting' });
  expect(lifeStore.row('s', row.seq).state).toBe('unknown');
  expect(r.dispatch).toHaveBeenCalledOnce();
  await r.owner.signOut();
});

it('waits for a busy recipient without restarting it or duplicating its queued input', async () => {
  const r = rig('idle-only'); await r.owner.signIn('A');
  r.send('current-turn'); await r.owner.quiescent('s');
  const queued = r.send('scheduled-after-current-turn');
  await r.owner.quiescent('s');
  expect(lifeStore.row('s', queued.seq).state).toBe('queued');
  expect(r.owner.recoverQueuedDelivery('s', 'scheduled-after-current-turn', true)).toEqual({ state: 'waiting' });
  r.send('scheduled-after-current-turn');
  expect(r.dispatch).toHaveBeenCalledOnce();
  r.idle(); await r.owner.quiescent('s');
  expect(lifeStore.row('s', queued.seq).state).toBe('accepted');
  expect(r.dispatch.mock.calls.map(call => call[1].message.id)).toEqual(['current-turn', 'scheduled-after-current-turn']);
  await r.owner.signOut();
});

it('does not automate a failed stage that requires a person', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.platform(async () => { throw Object.assign(new Error('sign-in required'), { awaitsPerson: true }); });
  r.send('held-sign-in'); await r.owner.quiescent('s');
  expect(r.owner.recoverQueuedDelivery('s', 'held-sign-in', true))
    .toEqual({ state: 'blocked', cause: 'sign-in required' });
  expect(r.owner.read('s').kind).toBe('failed');
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('never crosses a user stop to recover an earlier queued schedule', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.platform(() => new Promise<void>(() => {}));
  r.send('before-user-stop');
  await vi.waitFor(() => expect(r.owner.read('s').stage?.at).toBe('platform'));
  await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  await r.owner.quiescent('s');
  expect(r.owner.recoverQueuedDelivery('s', 'before-user-stop', true))
    .toEqual({ state: 'blocked', cause: 'The session is held: user-stop' });
  expect(r.dispatch).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('starts a failed start again after its backoff while the backend keeps answering, doubling the wait each time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const r = rig(); await r.owner.signIn('A');
    let refusals = 2;
    r.platform(async () => { if (refusals-- > 0) throw new Error('ASSISTANT_ROLE_UNAVAILABLE'); });
    const row = r.send('during-burst');
    await r.owner.quiescent('s');
    expect(r.owner.read('s').kind).toBe('failed');
    await vi.advanceTimersByTimeAsync(29_000);
    expect(r.owner.read('s').kind).toBe('failed');
    await vi.advanceTimersByTimeAsync(1_000); await r.owner.quiescent('s');
    // The second start failed too: its next try waits 60 s, not 30 s.
    expect(r.owner.read('s').kind).toBe('failed');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(r.dispatch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000); await r.owner.quiescent('s');
    expect(lifeStore.row('s', row.seq).state).toBe('accepted');
    expect(r.dispatch).toHaveBeenCalledOnce();
    await r.owner.signOut();
  } finally { vi.useRealTimers(); }
});

it('does not retry on its own a start that only a person can resolve', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const r = rig(); await r.owner.signIn('A');
    r.platform(async () => { throw Object.assign(new Error('sign in to the provider'), { awaitsPerson: true }); });
    r.send('held'); await r.owner.quiescent('s');
    expect(r.owner.read('s').kind).toBe('failed');
    r.platform(async () => {});
    await vi.advanceTimersByTimeAsync(60 * 60_000); await r.owner.quiescent('s');
    expect(r.owner.read('s').kind).toBe('failed');
    expect(r.dispatch).not.toHaveBeenCalled();
    await r.owner.signOut();
  } finally { vi.useRealTimers(); }
});

it('retries a start that keeps failing START_RETRIES times, then waits: a new delivery starts it once, with no retries anew', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const r = rig(); await r.owner.signIn('A');
    let starts = 0;
    r.platform(async () => { starts++; throw new Error('account unavailable'); });
    r.send('first'); await r.owner.quiescent('s');
    // 30 s, 1, 2, 4, 8 and 16 min: six retries; then a day passes with none.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000); await r.owner.quiescent('s');
    expect(starts).toBe(1 + START_RETRIES);
    r.send('second'); await r.owner.quiescent('s');
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000); await r.owner.quiescent('s');
    expect(starts).toBe(2 + START_RETRIES);
    expect(r.owner.read('s').kind).toBe('failed');
    await r.owner.signOut();
  } finally { vi.useRealTimers(); }
});

it('a person\'s stop on a failed start ends its retries, and nothing but the person starts it again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const r = rig(); await r.owner.signIn('A');
    let starts = 0;
    r.platform(async () => { starts++; throw new Error('account unavailable'); });
    r.send('first'); await r.owner.quiescent('s');
    await r.owner.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
    expect(r.owner.read('s')).toMatchObject({ kind: 'failed', awaitsPerson: true });
    // It reads as the writer says once the stop settled its error (idle), not as the failure it was.
    expect(displayStatus(r.owner.status('s'), 'idle')).toBe('idle');
    expect(displayStatus(r.owner.status('s'), 'error')).toBe('error');
    r.send('delivered-after-stop'); await r.owner.quiescent('s');
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000); await r.owner.quiescent('s');
    expect(starts).toBe(1);
    r.platform(async () => {});
    r.owner.start('s'); await r.owner.quiescent('s');
    expect(r.owner.read('s').kind).toBe('ready');
    await r.owner.signOut();
  } finally { vi.useRealTimers(); }
});

it('drops a failed start\'s pending retry when its account signs out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const r = rig(); await r.owner.signIn('A');
    const idle = vi.getTimerCount();
    r.platform(async () => { throw new Error('ASSISTANT_ROLE_UNAVAILABLE'); });
    r.send('before-sign-out'); await r.owner.quiescent('s');
    expect(r.owner.read('s').kind).toBe('failed');
    expect(vi.getTimerCount()).toBe(idle + 1);
    await r.owner.signOut();
    expect(vi.getTimerCount()).toBe(idle);
  } finally { vi.useRealTimers(); }
});

it('restarts the sessions the outage failed a bounded few at a time, the next once one of them is up', async () => {
  const ids = ['s1', 's2', 's3', 's4', 's5'];
  fixture.sqlite.exec(ids.map(id => `INSERT INTO sessions(id,project_id,title,runtime) VALUES ('${id}','p','${id}','acp')`).join(';'));
  let down = true;
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const starting = new Set<string>(); let most = 0;
  const dispatch = vi.fn<LegAdapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'native' }));
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ids, store: () => lifeStore,
    adapter: (sessionId: string) => ({ leg: 'acp', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        if (at === 'platform') {
          if (down) throw new Error('gugu-models:unreachable');
          starting.add(sessionId); most = Math.max(most, starting.size);
          const gate = Promise.withResolvers<void>(); gates.set(sessionId, gate);
          await gate.promise; starting.delete(sessionId);
        }
        return (at === 'identity' ? { kind: 'bound', agentUserId: `agent-${sessionId}` } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      }, dispatch, teardown: async () => {},
      onExit: () => () => {}, onAgent: () => () => {} }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  await owner.signIn('A');
  for (const id of ids) owner.enqueue({ sessionId: id, messageId: `m-${id}`, text: 'hi', kind: 'ordinary' });
  for (const id of ids) await owner.quiescent(id);
  expect(ids.map(id => owner.read(id).kind)).toEqual(ids.map(() => 'failed'));

  down = false;
  expect(owner.startAfterOutage(() => {})).toEqual(ids);
  await vi.waitFor(() => expect(starting.size).toBe(2));
  expect(ids.filter(id => owner.read(id).kind === 'failed')).toHaveLength(3);
  for (let released = 0; released < ids.length; released++) {
    await vi.waitFor(() => expect(gates.size).toBeGreaterThan(released));
    gates.get([...gates.keys()][released]!)!.resolve();
  }
  for (const id of ids) await owner.quiescent(id);
  expect(dispatch).toHaveBeenCalledTimes(ids.length);
  expect(most).toBe(2);
  await owner.signOut();
});
