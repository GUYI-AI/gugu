import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut, Timing } from '@gugu/core/local/session-life/types';
import type { LegAdapter } from './session-life-adapter';
import { SessionLife } from './session-life';
import { sendNowEndingTurn } from '../session-timeline/conversation-queue';
import { deliverSessionText, deliverSessionCancel, setSessionCancel, type SessionWriteTarget } from '../session-timeline/write-bridge';

const mocks = vi.hoisted(() => ({
  cancel: vi.fn(async () => ({ success: true })), read: vi.fn(async () => ({ isGenerating: true, activeTurnId: 'old' })),
  db: undefined as AppDb | undefined, life: undefined as SessionLife | undefined,
}));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
vi.mock('./session-life', async load => ({ ...await load<typeof import('./session-life')>(), sessionLife: () => mocks.life }));
vi.mock('../acp/runtime-process/host', () => ({ getAcpRuntimeClient: async () => ({ cancelTurn: mocks.cancel }) }));
vi.mock('../activity/signals', () => ({}));
vi.mock('../agents/plugin-registry', () => ({}));
vi.mock('../pty/answer-question', () => ({}));
vi.mock('./native-publication-host', () => ({ nativePersonalInputContext: async () => null }));
vi.mock('../acp/session-summary-reader', () => ({ readAcpSessionState: mocks.read }));

vi.mock('@main/lib/logger', () => ({ log: noopLogger }));
import { lifeStore } from './session-pending';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
});
afterEach(() => { fixture.close(); mocks.db = undefined; mocks.life = undefined; setSessionCancel(null); });

/** A session whose agent took `work` and is busy with it; `sent` lists what it was given since, and how. */
async function working(timing: Timing, admit?: LegAdapter['dispatch'], leg: LegAdapter['leg'] = 'acp') {
  const sent: string[] = [];
  let agent: (busy: boolean) => void = () => {};
  const life = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg, timing,
      run: async <K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }) =>
        (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing }) as StageOut[K],
      dispatch: async (have, row, context) => {
        sent.push(`${row.message.text}${context.steer ? ' (mid-turn)' : ''}`);
        return row.message.text !== 'work' && admit ? admit(have, row, context) : { result: 'accepted', nativeReceiptId: 'native' };
      },
      teardown: async () => {}, onExit: () => () => {}, onAgent: (_have, cb) => { agent = cb; return () => {}; } } satisfies LegAdapter),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  const send = async (text: string, steerIfBusy = false) => {
    life.enqueue({ sessionId: 's', messageId: text, text, kind: 'session-direct', delivery: { queue: true, origin: 'manual', ...(steerIfBusy ? { steerIfBusy } : {}) } });
    await life.quiescent('s');
  };
  mocks.life = life;
  setSessionCancel(async () => ({ cancelled: true }));
  const stop = () => deliverSessionCancel({ id: 's' } as SessionWriteTarget);
  await life.signIn('A');
  await send('work');
  expect(sent.splice(0)).toEqual(['work']);
  return { life, sent, send, stop, idle: async () => { agent(false); await life.quiescent('s'); },
    stopsTurn: (id: string) => life.insertWaitsBehindTurn('s', id), waiting: () => life.read('s').pending.items };
}

it.each(['next-tool-call', 'idle-only'] as const)('an inserted /compact waits for the running turn and never stops it (%s)', async timing => {
  const s = await working(timing);
  await s.send('/compact keep the plan', true);
  expect(s.sent).toEqual([]);
  expect(s.stopsTurn('/compact keep the plan')).toBe(false);
  expect(s.waiting()).toMatchObject([{ text: '/compact keep the plan', state: 'queued', waits: true }]);
  expect(s.waiting()[0]).not.toHaveProperty('inserted');
  // "Send now" on the waiting one changes nothing either.
  s.life.reviseQueued('s', { kind: 'insert', messageId: '/compact keep the plan' });
  await s.life.quiescent('s');
  expect(s.sent).toEqual([]);
  expect(s.stopsTurn('/compact keep the plan')).toBe(false);
  await s.idle();
  expect(s.sent).toEqual(['/compact keep the plan']);
  await s.life.signOut();
});

it.each(['/review', '/compactor', '/Users/me/notes.md is wrong', 'please /compact'])('any other words are inserted as before: %s', async text => {
  const steers = await working('next-tool-call');
  await steers.send(text, true);
  expect(steers.sent).toEqual([`${text} (mid-turn)`]);
  await steers.life.signOut();
});

it('an ordinary insert still stops the turn of an agent that takes nothing mid-reply', async () => {
  const s = await working('idle-only');
  await s.send('/review', true);
  expect(s.stopsTurn('/review')).toBe(true);
  await s.life.signOut();
});

it.each(['stopped', 'dispatched'] as const)('retries the same queued cancellation once and retires it when %s', async outcome => {
  const s = await working('idle-only');
  await s.send('later', true);
  const start = (turn: string, retry = false) => s.life.beginInsertCancellation('s', 'later', turn, retry);
  const first = start('t1')!;
  expect(start('t1', true)).toBeUndefined();
  first(true);
  expect(s.waiting()[0]).toMatchObject({ inserted: true, insertCancellationRetry: true });
  expect(start('t2', true)).toBeUndefined();
  const retry = start('t1', true)!;
  expect(retry).toBeTypeOf('function');
  expect(start('t1', true)).toBeUndefined();
  expect(s.waiting()[0]).not.toHaveProperty('insertCancellationRetry');
  if (outcome === 'stopped') s.life.stopTurn('s');
  else await s.idle();
  retry(true);
  expect(s.waiting().some(row => row.insertCancellationRetry)).toBe(false);
  expect(start('t1', true)).toBeUndefined();
  expect(s.sent).toEqual(outcome === 'dispatched' ? ['later'] : []);
  await s.life.signOut();
});

it.each([true, false])('/clear is refused while the agent works (inserted: %s), and runs once it is idle', async inserted => {
  const s = await working('next-tool-call');
  await expect(s.send('/clear', inserted)).rejects.toMatchObject({ admission: 'rejected', message: expect.stringContaining('/clear') });
  expect(s.waiting()).toEqual([]);
  await s.idle();
  await s.send('/clear');
  expect(s.sent).toEqual(['/clear']);
  await s.life.signOut();
});

it.each(['next-tool-call', 'idle-only'] as const)('a queued /compact goes once its interrupted turn goes idle (%s)', async timing => {
  const s = await working(timing);
  await s.send('/compact');
  await s.stop();
  expect(s.sent).toEqual([]);
  await s.idle();
  expect(s.sent).toEqual(['/compact']);
  await s.life.signOut();
});

it.each(['next-tool-call', 'idle-only'] as const)('what is sent after a waiting /compact goes after it (%s)', async timing => {
  const s = await working(timing);
  await s.send('/compact');
  await s.send('then run the tests', true);
  expect(s.sent).toEqual([]);
  expect(s.stopsTurn('then run the tests')).toBe(false);
  await s.idle();
  expect(s.sent).toEqual(['/compact']);
  await s.idle();
  expect(s.sent).toEqual(['/compact', 'then run the tests']);
  await s.life.signOut();
});


it.each(['busy', 'lost'])('Stop leaves the next message queued and never replays an uncertain insert (%s)', async outcome => {
  const requested = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<{ result: 'agent-busy' }>();
  const accept = vi.fn<LegAdapter['dispatch']>().mockImplementationOnce(() => {
    requested.resolve();
    return receipt.promise;
  }).mockResolvedValue({ result: 'accepted', nativeReceiptId: 'native' });
  const s = await working('next-tool-call', accept);
  const pending = s.send('steer', true);
  await requested.promise;
  s.life.enqueue({ sessionId: 's', messageId: 'next', text: 'next', kind: 'session-direct', delivery: { queue: true, origin: 'manual' } });
  await s.stop();
  expect(s.sent).toEqual(['steer (mid-turn)']);
  if (outcome === 'lost') {
    receipt.reject(new Error('Connection closed during admission'));
    await pending;
    expect(s.waiting()).toMatchObject([{ text: 'steer', state: 'unknown' }]);
    expect(s.sent).toEqual(['steer (mid-turn)', 'next']);
    await s.life.signOut();
    return;
  }
  receipt.resolve({ result: 'agent-busy' });
  await pending;
  expect(s.life.status('s').kind).toBe('ready');
  expect(s.waiting()).toMatchObject([{ text: 'steer', state: 'queued', waits: true }, { text: 'next' }]);
  expect(s.waiting()[0]).not.toHaveProperty('inserted');
  expect(lifeStore.pending('s').inserted).toEqual([]);
  expect(lifeStore.unaccepted('s')[0]?.message.delivery?.sentNow).toBeUndefined();
  expect(s.sent).toEqual(['steer (mid-turn)']);
  await s.idle();
  expect(s.sent).toEqual(['steer (mid-turn)', 'steer']);
  await s.idle();
  await s.idle();
  expect(s.sent).toEqual(['steer (mid-turn)', 'steer', 'next']);
  await s.life.signOut();
});

it('a refused compact steer becomes ordinary waiting and dispatches once the same run is idle', async () => {
  const s = await working('next-tool-call', async (_have, _row, { steer }) =>
    steer ? { result: 'agent-busy' } : { result: 'accepted', nativeReceiptId: 'native' });
  try {
    const text = 'q599-compact-probe';
    await s.send(text, true);
    expect(s.sent).toEqual([text + ' (mid-turn)']);
    expect(s.life.read('s').kind).toBe('ready');
    expect(s.waiting()).toMatchObject([{ text, state: 'queued', waits: true }]);
    expect(s.waiting()[0]).not.toHaveProperty('inserted');
    expect(lifeStore.pending('s').inserted).toEqual([]);
    expect(lifeStore.unaccepted('s')[0]?.message.delivery?.sentNow).toBeUndefined();
    await s.send('next');
    expect(s.sent).toEqual([text + ' (mid-turn)']);
    await s.idle();
    expect(s.sent).toEqual([text + ' (mid-turn)', text]);
    expect(s.waiting()).toMatchObject([{ text: 'next', state: 'queued' }]);
    await s.idle();
    await s.idle();
    expect(s.sent).toEqual([text + ' (mid-turn)', text, 'next']);
    expect(s.waiting()).toEqual([]);
  } finally { await s.life.signOut(); }
});

it('pumps the refused steer in order when its compact reported idle before the busy receipt arrived', async () => {
  const requested = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<{ result: 'agent-busy' }>();
  const dispatch = vi.fn<LegAdapter['dispatch']>().mockImplementationOnce(() => {
    requested.resolve();
    return receipt.promise;
  }).mockResolvedValue({ result: 'accepted', nativeReceiptId: 'native' });
  const s = await working('next-tool-call', dispatch);
  const pending = s.send('first', true);
  try {
    await requested.promise;
    s.life.enqueue({ sessionId: 's', messageId: 'second', text: 'second', kind: 'session-direct', delivery: { queue: true, origin: 'manual' } });
    const idle = s.idle();
    receipt.resolve({ result: 'agent-busy' });
    await Promise.all([pending, idle]);
    expect(s.life.read('s').kind).toBe('ready');
    expect(s.sent).toEqual(['first (mid-turn)', 'first']);
    await s.idle();
    expect(s.sent).toEqual(['first (mid-turn)', 'first', 'second']);
  } finally {
    receipt.resolve({ result: 'agent-busy' });
    await pending;
    await s.life.signOut();
  }
});

async function refusal(runtime: 'acp' | 'pty', text: string, id = 'denial') {
  const turn = runtime === 'acp' ? mocks.life?.busyTurn('s') : undefined;
  const target = { id: 's', projectId: 'p', runtime } as SessionWriteTarget;
  await deliverSessionText(target, { text, clientMessageId: id, afterTurn: true });
  await sendNowEndingTurn('s', id, turn);
}

it.each(['before', 'after', 'reconnect'])('a busy ACP denial goes once, ahead of queued words (cancel ACK: %s)', async order => {
  const s = await working('next-tool-call');
  await s.send('waiting');
  const ack = Promise.withResolvers<{ success: boolean }>();
  const cancelling = Promise.withResolvers<void>();
  mocks.cancel.mockImplementationOnce(() => { cancelling.resolve(); return ack.promise; });
  const answer = refusal('acp', 'denied');
  await Promise.race([cancelling.promise, answer]);
  expect(mocks.cancel).toHaveBeenCalledWith({ sessionId: 's', turnId: 'old', forMessage: true });
  expect(s.sent).toEqual([]);
  if (order === 'before') { ack.resolve({ success: true }); await answer; }
  if (order === 'reconnect') { await s.life.signOut(); await s.life.signIn('A'); await s.life.quiescent('s'); }
  if (order !== 'reconnect') await s.idle();
  expect(s.sent).toEqual(['denied']);
  ack.resolve({ success: true });
  await answer;
  await s.idle();
  expect(s.sent).toEqual(['denied', 'waiting']);
  await s.life.signOut();
});

it.each(['app-install', 'device-capability'])('%s terminal denial uses the terminal idle boundary despite a delayed receipt', async source => {
  const receipt = Promise.withResolvers<{ result: 'accepted'; nativeReceiptId: string }>();
  const s = await working('next-tool-call', () => receipt.promise, 'pty');
  fixture.sqlite.exec("UPDATE sessions SET runtime='pty', provider='claude' WHERE id='s'");
  await s.send('waiting');
  await refusal('pty', source);
  expect(mocks.read).not.toHaveBeenCalled();
  expect(s.sent).toEqual([]);
  expect(s.waiting().find(item => item.messageId === 'denial')).toMatchObject({ discardable: true, inserted: true });
  const dispatch = s.idle();
  await vi.waitFor(() => expect(s.sent).toEqual([source]));
  receipt.resolve({ result: 'accepted', nativeReceiptId: source });
  await dispatch;
  await s.idle();
  expect(s.sent).toEqual([source, 'waiting']);
  await s.life.signOut();
});

it('does not promote or interrupt a terminal denial already in flight', async () => {
  const receipt = Promise.withResolvers<{ result: 'accepted'; nativeReceiptId: string }>();
  const s = await working('next-tool-call', () => receipt.promise, 'pty');
  fixture.sqlite.exec("UPDATE sessions SET runtime='pty', provider='claude' WHERE id='s'");
  await s.idle();
  try {
    await refusal('pty', 'in flight');
    expect(s.sent).toEqual(['in flight']);
    expect(s.waiting()).toMatchObject([{ state: 'dispatching', discardable: true }]);
    expect(mocks.read).not.toHaveBeenCalled();
  } finally {
    receipt.resolve({ result: 'accepted', nativeReceiptId: 'terminal' });
    await s.life.quiescent('s');
    await s.life.signOut();
  }
  expect(s.sent).toEqual(['in flight']);
});

it('a late state read for a second refusal cannot cancel the first note', async () => {
  const s = await working('next-tool-call');
  const reading = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<{ isGenerating: boolean; activeTurnId: string }>();
  mocks.read.mockResolvedValueOnce({ isGenerating: true, activeTurnId: 'old' })
    .mockImplementationOnce(() => { reading.resolve(); return delayed.promise; });
  await refusal('acp', 'A', 'a');
  const second = refusal('acp', 'B', 'b');
  await Promise.race([reading.promise, second]);
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(s.sent).toEqual([]);
  await s.idle();
  expect(s.sent).toEqual(['A']);
  delayed.resolve({ isGenerating: true, activeTurnId: 'turn-A' });
  await second;
  expect(mocks.cancel.mock.calls).toEqual([[{ sessionId: 's', turnId: 'old', forMessage: true }]]);
  await s.idle();
  expect(s.sent).toEqual(['A', 'B']);
  await s.idle();
  expect(s.sent).toEqual(['A', 'B']);
  await s.life.signOut();
});
