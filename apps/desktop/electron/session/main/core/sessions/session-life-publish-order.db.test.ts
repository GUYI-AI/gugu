import Database from 'better-sqlite3';
import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import { InsertPlaces } from '@gugu/session-core/session-record/inserts';
import { lifeInserts, waitingMessage, type LifeView } from '@shared/core/sessions/session-life';
import type { LegAdapter } from './session-life-adapter';
import { SessionLife } from './session-life';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { lifeStore } from './session-pending';

/**
 * `InsertPlaces` lets go of a held message as taken only when the last view it saw had the row on its way (`sending`):
 * the one way a row leaves the host taken is its accepted receipt, written only from `dispatching`. This holds only if
 * every row is published as `dispatching` before the view without it. It is: `apply` commits the dispatch with its
 * `dispatching` receipt and publishes in one synchronous call, and the accepted receipt is a later event. Here with the
 * real owner, store and publication, as the host feeds `session-inserts`.
 */
let fixture: Awaited<ReturnType<typeof openFixture>>;
let blocker: Database.Database;
beforeEach(async () => {
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,config) VALUES ('s','p','S',json_object('version','1','type','acp','agentDisplayName','S'))");
  fixture.sqlite.pragma('busy_timeout=1');
  blocker = new Database(fixture.sqlite.name);
});
afterEach(() => { blocker.close(); fixture.close(); mocks.db = undefined; });

function rig() {
  let agent: ((busy: boolean) => void) | undefined;
  const dispatch = vi.fn<LegAdapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'native' }));
  const failed = vi.fn();
  const views: LifeView[] = [];
  const places = new InsertPlaces();
  const owner = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      }, dispatch, teardown: async () => {},
      onExit: () => () => {}, onAgent: (_have, cb) => { agent = cb; return () => {}; } }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {},
    publish: (view) => {
      views.push(view);
      places.hold(lifeInserts(view), null, view.pending.items.filter(row => waitingMessage(row, view.hold)).map(row => row.messageId));
    },
    removed: () => {}, failed, now: Date.now });
  return { owner, dispatch, failed, views, places,
    idle: () => agent!(false),
    send: (id: string) => owner.enqueue({ sessionId: 's', messageId: id, text: id, kind: 'ordinary' }) };
}

/** The state of `id` in the last published view that still had it. */
function lastSeen(views: readonly LifeView[], id: string): string | undefined {
  return views.findLast(view => view.pending.items.some(row => row.messageId === id))?.pending.items.find(row => row.messageId === id)?.state;
}

function takenAndKept(r: ReturnType<typeof rig>, ids: readonly string[]) {
  for (const id of ids) {
    expect(r.views.at(-1)!.pending.items.some(row => row.messageId === id), `${id}: gone from the view`).toBe(false);
    expect(lastSeen(r.views, id), `${id}: last published on its way`).toBe('dispatching');
    expect(r.places.list().find(one => one.insert.id === id)?.insert.delivery, `${id}: kept as taken`).toEqual({ state: 'accepted' });
  }
}

it('publishes a row on its way before the view it is gone from: sent while idle, steered while busy, one after another', async () => {
  const r = rig(); await r.owner.signIn('A');
  // The first opens a turn; the second goes into it mid-reply (steered).
  r.send('first'); r.send('second');
  await r.owner.quiescent('s');
  expect(r.dispatch.mock.calls.map(call => [call[1].message.id, call[2].steer])).toEqual([['first', false], ['second', true]]);
  r.idle(); await r.owner.quiescent('s');
  r.send('third'); await r.owner.quiescent('s');
  expect(r.dispatch).toHaveBeenCalledTimes(3);
  takenAndKept(r, ['first', 'second', 'third']);
  expect(r.failed).not.toHaveBeenCalled();
  await r.owner.signOut();
});

it('publishes a row on its way before the view it is gone from when its accepted receipt waits out a write lock', async () => {
  const r = rig(); await r.owner.signIn('A');
  r.dispatch.mockImplementationOnce(async () => {
    blocker.exec("BEGIN IMMEDIATE; UPDATE projects SET name='locked' WHERE id='p'");
    return { result: 'accepted', nativeReceiptId: 'locked' };
  });
  r.send('locked');
  await vi.waitFor(() => expect(r.failed).toHaveBeenCalledTimes(1));
  expect(lastSeen(r.views, 'locked')).toBe('dispatching');
  blocker.exec('COMMIT');
  await r.owner.quiescent('s');
  takenAndKept(r, ['locked']);
  await r.owner.signOut();
});
