import type { StageName, StageOut } from '@gugu/core/local/session-life/types';
import { noopLogger } from '@gugu/session-shared/logger';
import type { AppDb } from '@main/db/client';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
vi.mock('./native-publication-host', () => ({ nativePersonalInputContext: async () => null }));
vi.mock('@main/lib/logger', () => ({ log: noopLogger }));
import { lifeStore } from './session-pending';

const GO_ON = { text: 'go on', messageId: 'c1' };
let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime) VALUES ('s','p','S','acp')");
});
afterEach(() => { fixture.close(); mocks.db = undefined; });

/** One host process on the test's database. Its agent works on what it takes until `finish`; `log` is what happened, in order. */
function host() {
  const log: string[] = [];
  const faults = { start: false, teardown: false };
  let agent: (busy: boolean) => void = () => {};
  const life = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
      run: async <K extends StageName>(at: K, _have: unknown, ctx: { gen: unknown }) => {
        if (at === 'identity') log.push('start');
        if (at === 'process' && faults.start) throw new Error('engine did not start');
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      },
      dispatch: async (_have, row) => { log.push(row.message.text); return { result: 'accepted', nativeReceiptId: 'native' }; },
      teardown: async () => { log.push('teardown'); if (faults.teardown) { faults.teardown = false; throw new Error('engine did not stop'); } },
      onExit: () => () => {}, onAgent: (_have, cb) => { agent = cb; return () => {}; } }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  const send = async (text: string) => {
    life.enqueue({ sessionId: 's', messageId: text, text, kind: 'session-direct', delivery: { queue: true, origin: 'manual' } });
    await life.quiescent('s');
  };
  const finish = async () => { agent(false); await life.quiescent('s'); };
  /** What reloadEmdashSession does. The engine says it is idle as its reply ends, before the reload tears it down. */
  const change = async (options: { cut?: boolean; endReply?: () => Promise<boolean>; record?: () => Promise<void> } = {}) => {
    await life.reconfigure('s', { continueWith: GO_ON,
      endReply: options.endReply ?? (async () => { log.push('reply ended'); agent(false); return options.cut ?? true; }),
      record: async () => { log.push('settings written'); await options.record?.(); } });
  };
  return { life, log, faults, send, finish, change, waiting: () => life.read('s').pending.items };
}

/** A reply is running and two messages of the person wait behind it. */
async function replying() {
  const h = host();
  await h.life.signIn('A');
  await h.send('work'); await h.send('one'); await h.send('two');
  expect(h.log.splice(0)).toEqual(['start', 'work']);
  return h;
}
async function answerAll(h: ReturnType<typeof host>) {
  for (let i = 0; i < 4; i += 1) await h.finish();
}

it('a setting changed during a reply: the reply is carried on first, then every waiting message goes once, in order', async () => {
  const h = await replying();
  await h.change(); await h.life.quiescent('s');
  await answerAll(h);
  expect(h.log).toEqual(['reply ended', 'teardown', 'settings written', 'start', 'go on', 'one', 'two']);
  expect(h.waiting()).toEqual([]);
});

it('a reply that finished by itself is not carried on, and what waits still goes', async () => {
  const h = await replying();
  await h.change({ cut: false }); await h.life.quiescent('s');
  await answerAll(h);
  expect(h.log).toEqual(['reply ended', 'teardown', 'settings written', 'start', 'one', 'two']);
});

it.each([
  ['the reply cannot be stopped', { endReply: async () => { throw new Error('cancel refused'); } }, 'cancel refused'],
  ['the settings cannot be written', { record: async () => { throw new Error('disk full'); } }, 'disk full'],
] as const)('%s: the change fails, and what waits goes all the same', async (_how, fault, message) => {
  const h = await replying();
  await expect(h.change(fault)).rejects.toThrow(message);
  await h.life.quiescent('s'); await answerAll(h);
  expect(h.log.filter(entry => entry !== 'settings written' && entry !== 'reply ended')).toEqual(['teardown', 'start', 'one', 'two']);
});

it('an engine that cannot be stopped leaves a failure to retry, not a session stuck stopping', async () => {
  const h = await replying();
  h.faults.teardown = true;
  await expect(h.change({ record: async () => { if (h.life.read('s').kind === 'failed') throw new Error('could not be stopped'); } })).rejects.toThrow('could not be stopped');
  await h.life.quiescent('s');
  expect(h.life.read('s').kind).toBe('failed');
  h.life.start('s', 'retry'); await h.life.quiescent('s'); await answerAll(h);
  expect(h.log.slice(-3)).toEqual(['start', 'one', 'two']);
});

it('a start that fails keeps them all; Try again carries the reply on once', async () => {
  const h = await replying();
  h.faults.start = true;
  await h.change(); await h.life.quiescent('s');
  expect(h.life.read('s').kind).toBe('failed');
  await h.change({ cut: false }); await h.life.quiescent('s');
  h.faults.start = false; h.log.length = 0;
  h.life.start('s', 'retry'); await h.life.quiescent('s'); await answerAll(h);
  expect(h.log).toEqual(['start', 'go on', 'one', 'two']);
});

it('two changes at once carry the reply on once', async () => {
  const h = await replying();
  await Promise.all([h.change(), h.change({ cut: false })]); await h.life.quiescent('s');
  await answerAll(h);
  expect(h.log.filter(entry => ['start', 'go on', 'one', 'two'].includes(entry))).toEqual(['start', 'go on', 'one', 'two']);
});

it.each(['while the reply is being ended', 'after a failed start'] as const)('the person stops the session %s: nothing carries the reply on later', async when => {
  const h = await replying();
  const stop = () => h.life.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  if (when === 'after a failed start') {
    h.faults.start = true;
    await h.change(); await h.life.quiescent('s'); await stop();
    h.faults.start = false;
  } else {
    let stopped: Promise<void> | undefined;
    await h.change({ endReply: async () => { stopped = stop(); return true; } });
    await stopped;
  }
  h.life.start('s', 'retry'); await h.life.quiescent('s'); await answerAll(h);
  expect(h.log).not.toContain('go on');
  // Their own messages are still theirs.
  expect([...h.log.filter(entry => entry === 'one' || entry === 'two'), ...h.waiting().map(row => row.text)]).toEqual(['one', 'two']);
});

it('stopped by the person while its settings change, the session stays stopped, and their messages wait for them', async () => {
  const h = await replying();
  let stopped: Promise<void> | undefined;
  await h.change({ endReply: async () => { stopped = h.life.interrupt('s', { k: 'interrupt', reason: 'user-stop' }); return true; } });
  await stopped; await h.life.quiescent('s');
  expect(h.log).not.toContain('start');
  expect(h.life.read('s')).toMatchObject({ kind: 'dormant', hold: 'user-stop' });
  expect(h.waiting()).toMatchObject([{ text: 'one', held: true }, { text: 'two', held: true }]);
});

it('Stop in the conversation while the settings change ends that reply for good; what waits behind it goes', async () => {
  const h = await replying();
  await h.change({ endReply: async () => { h.life.stopTurn('s'); return true; } });
  await h.life.quiescent('s'); await answerAll(h);
  expect(h.log.filter(entry => entry !== 'teardown' && entry !== 'settings written')).toEqual(['start', 'one', 'two']);
});

it('a session stopped earlier and running again still restarts for new settings', async () => {
  const h = await replying();
  await h.life.interrupt('s', { k: 'interrupt', reason: 'user-stop' });
  h.life.start('s', 'retry'); await h.life.quiescent('s');
  h.log.length = 0;
  await h.change({ cut: false }); await h.life.quiescent('s');
  expect(h.log).toContain('start');
  expect(h.life.read('s').kind).toBe('ready');
});

it.each(['while the reply is being ended', 'after a failed start'] as const)('the person writes something new %s: it takes the place of carrying the reply on', async when => {
  const h = await replying();
  const write = () => { h.life.enqueue({ sessionId: 's', messageId: 'three', text: 'three', kind: 'session-direct', delivery: { queue: true, origin: 'manual' } }); };
  if (when === 'after a failed start') {
    h.faults.start = true;
    await h.change(); await h.life.quiescent('s');
    h.faults.start = false; write();
  } else await h.change({ endReply: async () => { write(); return true; } });
  await h.life.quiescent('s'); await answerAll(h);
  expect(h.log.filter(entry => ['go on', 'one', 'two', 'three'].includes(entry))).toEqual(['one', 'two', 'three']);
});

it('the line that carries a reply on stays Gugu\'s own once stored: not to edit, reorder or take back', async () => {
  const h = await replying();
  h.faults.start = true;
  await h.change(); await h.life.quiescent('s');
  const row = h.waiting().find(item => item.messageId === GO_ON.messageId)!;
  expect(row).toMatchObject({ text: 'go on', state: 'queued', discardable: false });
  expect(row).not.toHaveProperty('returnable');
  expect(row).not.toHaveProperty('waits');
  for (const revision of [{ kind: 'text', messageId: 'c1', text: 'x' }, { kind: 'order', messageIds: ['c1', 'one'] }] as const) {
    expect(() => h.life.reviseQueued('s', revision)).toThrow(/only the person's own/);
  }
  await expect(h.life.discardRow('s', 'c1')).rejects.toThrow(/cannot be discarded/);
});

it.each(['before', 'after'] as const)('the host goes away %s the settings are written: the next one sends what waits', async when => {
  const gone = await replying();
  let reached!: () => void;
  const there = new Promise<void>(resolve => { reached = resolve; });
  const never = new Promise<never>(() => {});
  void gone.change(when === 'before' ? { endReply: () => { reached(); return never; } } : { record: () => { reached(); return never; } });
  await there;
  const next = host();
  await next.life.signIn('A'); await next.life.quiescent('s'); await answerAll(next);
  expect(next.log).toEqual(['start', 'one', 'two']);
});
