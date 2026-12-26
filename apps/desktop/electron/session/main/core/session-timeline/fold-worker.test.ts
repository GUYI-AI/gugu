import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FoldRequest } from './fold';
import type { FoldLane } from './fold-schedule';

// The process's port to its parent and its folds are fakes: each fold waits until the test lets it finish, then its write
// until the test lets that finish too, so the test sees which folds are running at every point.
const port = vi.hoisted(() => {
  const listeners: Array<(message: unknown) => void> = [];
  const sent: Array<Record<string, unknown>> = [];
  return { onMessage: (listener: (message: unknown) => void) => { listeners.push(listener); return () => {}; }, sent,
    onDisconnect: () => () => {}, emit: (_event: 'message', message: unknown) => listeners.forEach((listener) => listener(message)),
    send: (reply: Record<string, unknown>) => { sent.push(reply); } };
});
const folds = vi.hoisted(() => [] as Array<{ session: string; request: FoldRequest; renamed: number; finish(): void; written(): void; writing: boolean }>);
vi.mock('@gugu/session-wire/util/process-runtime', () => ({ resolveParentPort: () => port }));
vi.mock('./fold', () => ({
  openFold: (request: FoldRequest) => new Promise((resolve) => {
    const entry = { session: request.sessionId, request, renamed: 0, writing: false, finish: () => {}, written: () => {} };
    // A fold with nothing in it yet, as a feed reads one; `recordRenamed` counted.
    const lines: string[] = [];
    let tell = (_change: object) => {};
    const fold = { dispose: () => {}, subscribe: (listener: (change: object) => void) => { tell = listener; return () => {}; },
      catchUp: async () => { lines.push('gugu:read'); tell({}); }, recordRenamed: () => { entry.renamed += 1; }, tail: () => [],
      questions: () => new Map(), journalLines: () => lines, epoch: 'e', storedCount: 0, lostCount: 0, segmentEnds: () => [],
      recentActions: () => [], agents: [], awaiting: () => [], lineage: () => [], missingRefs: () => [], partialLines: () => [] };
    entry.finish = () => resolve({ fold, write: () => new Promise<void>((done) => { entry.writing = true; entry.written = done; }) });
    folds.push(entry);
  }),
}));

beforeAll(async () => { await import('./fold-worker'); });

let id = 0;
const ask = (session: string, lane: FoldLane) => port.emit('message', { id: ++id, lane,
  fold: { sessionId: session, checkpoint: `/archive/${session}.json`, turns: `/archive/${session}.turns`, locator: { harness: 'claude', providerSessionId: session, roots: [] }, journal: null } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const runningNow = () => folds.filter((fold) => !fold.writing).map((fold) => fold.session);

describe('the fold process', () => {
  it('runs two opens beside an index fold, holds a third, and a session\'s next fold until its last is written', async () => {
    ask('big', 'index');
    ask('small', 'open');
    ask('other', 'open');
    ask('third', 'open');
    ask('big', 'open');
    await settle();
    expect(runningNow()).toEqual(['big', 'small', 'other']);

    folds[1]!.finish();
    await settle();
    // `small` is writing: its place in the open lane is still taken until its checkpoint is written.
    expect(runningNow()).toEqual(['big', 'other']);
    folds[1]!.written();
    await settle();
    // `third` goes before `big`'s open, which waits for `big`'s index fold.
    expect(folds.map((fold) => fold.session)).toEqual(['big', 'small', 'other', 'third']);

    for (const fold of folds.slice(2)) fold.finish();
    await settle();
    for (const fold of folds.slice(2)) fold.written();
    folds[0]!.finish();
    await settle();
    expect(folds).toHaveLength(4);
    folds[0]!.written();
    await settle();
    expect(folds.map((fold) => fold.session)).toEqual(['big', 'small', 'other', 'third', 'big']);
  });

  it('folds a live pty session again from the record a later open names, and attaches that open to the same fold; an index fold does not move it', async () => {
    const request = (providerSessionId: string) => ({ sessionId: 'moved', checkpoint: '/archive/moved.json', turns: '/archive/moved.turns',
      journal: null, locator: { harness: 'codex', providerSessionId, roots: ['/codex/sessions'] } });
    port.emit('message', { id: ++id, open: request('thread-a') });
    await settle();
    const live = folds.at(-1)!;
    expect(live.session).toBe('moved');
    live.finish();
    await settle();
    live.written();
    await settle();

    // The same record, its roots looked in differently (an index read): the fold goes on as it is.
    port.emit('message', { id: ++id, open: { ...request('thread-a'), locator: { harness: 'codex', providerSessionId: 'thread-a', roots: [] } } });
    await settle();
    expect(live.renamed).toBe(0);

    // The agent forked onto a new record while a reader holds the fold: the next open names it, and the fold reads it.
    port.emit('message', { id: ++id, open: request('thread-b') });
    await settle();
    expect(live.renamed).toBe(1);
    expect(live.request.locator?.providerSessionId).toBe('thread-b');

    // An index fold of an entry held past its eviction still names the record it was opened on: the live fold stays
    // on the one its reader follows.
    port.emit('message', { id: ++id, lane: 'index', fold: request('thread-a') });
    await settle();
    expect(live.renamed).toBe(1);
    expect(live.request.locator?.providerSessionId).toBe('thread-b');
    expect(folds.filter((fold) => fold.session === 'moved')).toHaveLength(1);
  });

  it('attaches a later open of a live ACP session to its fold as it is: its journal names its records', async () => {
    const request = { sessionId: 'acp', checkpoint: '/archive/acp.json', turns: '/archive/acp.turns', journalPrimary: true,
      journal: { harness: 'gugu', providerSessionId: 'acp', roots: [] }, locator: null, place: { harness: 'codex', roots: ['/codex/sessions'] } };
    port.emit('message', { id: ++id, open: request });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();

    port.emit('message', { id: ++id, open: request });
    await settle();
    expect(live.renamed).toBe(0);
    expect(folds.filter((fold) => fold.session === 'acp')).toHaveLength(1);
  });

  it('sends what a catch-up read before it answers it', async () => {
    port.emit('message', { id: ++id, open: { sessionId: 'caught', checkpoint: '/archive/caught.json', turns: '/archive/caught.turns',
      journal: null, locator: { harness: 'claude', providerSessionId: 'caught', roots: [] } } });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();
    const { feed } = (port.sent.findLast((reply) => 'opened' in reply) as { opened: { feed: number } }).opened;

    const asked = ++id;
    port.emit('message', { id: asked, feed, call: { catchUp: true } });
    await settle();
    const push = port.sent.findIndex((reply) => (reply.push as { journalKeys?: string[] } | undefined)?.journalKeys?.includes('gugu:read'));
    const answer = port.sent.findIndex((reply) => reply.id === asked && 'result' in reply);
    expect(push).toBeGreaterThan(-1);
    expect(push).toBeLessThan(answer);
  });

  // A restart removes the session's archive once its timeline is closed (`restartSession`): a fold still writing then
  // would put the old run's checkpoint and turns back.
  it('answers the close of a fold\'s last feed only once the fold wrote all it will', async () => {
    port.emit('message', { id: ++id, open: { sessionId: 'closing', checkpoint: '/archive/closing.json', turns: '/archive/closing.turns',
      journal: null, locator: { harness: 'claude', providerSessionId: 'closing', roots: [] } } });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();
    const { feed } = (port.sent.findLast((reply) => 'opened' in reply) as { opened: { feed: number } }).opened;

    live.writing = false;
    const closing = ++id;
    port.emit('message', { id: closing, feed, close: true });
    await settle();
    expect(live.writing).toBe(true);
    expect(port.sent.filter((reply) => reply.id === closing)).toEqual([]);
    live.written();
    await settle();
    expect(port.sent.filter((reply) => reply.id === closing)).toEqual([{ id: closing, result: null }]);
  });

  it('drops a session\'s archive only once its live fold, still read by another feed, wrote all it will', async () => {
    const request = { sessionId: 'dropped', checkpoint: '/archive/dropped/checkpoint.json', turns: '/archive/dropped/turns',
      journal: null, locator: { harness: 'claude', providerSessionId: 'dropped', roots: [] } };
    port.emit('message', { id: ++id, open: request });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();
    // A second reader of the same fold (another entry, a once read): closing the first leaves the fold open.
    port.emit('message', { id: ++id, open: request });
    await settle();
    const [first, second] = port.sent.filter((reply) => (reply as { opened?: { feed: number } }).opened)
      .slice(-2).map((reply) => (reply as { opened: { feed: number } }).opened.feed);
    const closing = ++id;
    port.emit('message', { id: closing, feed: first, close: true });
    await settle();
    expect(port.sent.filter((reply) => reply.id === closing)).toEqual([{ id: closing, result: null }]);

    live.writing = false;
    const dropping = ++id;
    port.emit('message', { id: dropping, drop: request.checkpoint });
    await settle();
    expect(live.writing).toBe(true);
    expect(port.sent.filter((reply) => reply.id === dropping)).toEqual([]);
    live.written();
    await vi.waitFor(() => expect(port.sent.filter((reply) => reply.id === dropping)).toEqual([{ id: dropping, result: null }]));
    expect(port.sent).toContainEqual({ feed: second, failed: { name: 'Error', message: 'the session\'s archive was removed' } });
  });

  // A last feed's close is not one of the session's jobs: the drop after it must still wait for what it is writing.
  it('removes nothing a closing fold writes after the drop: the drop waits for the close', async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'fold-worker-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const checkpoint = join(root, 'closing-dropped', 'checkpoint.json');
    await mkdir(dirname(checkpoint), { recursive: true });
    await writeFile(checkpoint, '{}');
    port.emit('message', { id: ++id, open: { sessionId: 'closing-dropped', checkpoint, turns: join(dirname(checkpoint), 'turns'),
      journal: null, locator: { harness: 'claude', providerSessionId: 'closing-dropped', roots: [] } } });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();
    const { feed } = (port.sent.findLast((reply) => 'opened' in reply) as { opened: { feed: number } }).opened;

    live.writing = false;
    port.emit('message', { id: ++id, feed, close: true });
    await settle();
    expect(live.writing).toBe(true);
    const dropping = ++id;
    port.emit('message', { id: dropping, drop: checkpoint });
    await settle();
    expect(port.sent.filter((reply) => reply.id === dropping)).toEqual([]);
    // The close's write lands, its turns' folder made as the turn store makes it (`mkdir` recursive), then settles.
    await mkdir(join(dirname(checkpoint), 'turns', 'g'), { recursive: true });
    await writeFile(join(dirname(checkpoint), 'turns', 'g', '0.jsonl'), '{}\n');
    live.written();
    await vi.waitFor(() => expect(port.sent.filter((reply) => reply.id === dropping)).toEqual([{ id: dropping, result: null }]));
    expect(existsSync(dirname(checkpoint))).toBe(false);
  });

  // Read whole before `started` is said: a process that runs out of memory reading it has said only this.
  it('says a session is read from when its turn comes, before anything is read, and not while it waits', async () => {
    // What the cases before left running gives its place back first.
    for (const fold of folds) { fold.finish(); await settle(); fold.written(); }
    await settle();
    const began = () => port.sent.filter((reply) => 'began' in reply).map((reply) => reply.id);
    const before = began().length;
    const ids = ['began-a', 'began-b', 'began-c'].map((session) => { ask(session, 'open'); return id; });
    await settle();
    expect(began().slice(before)).toEqual(ids.slice(0, 2));
    for (let next = 0; next < 3; next += 1) {
      const fold = folds.findLast((one) => one.session === ['began-a', 'began-b', 'began-c'][next])!;
      fold.finish();
      await settle();
      fold.written();
      await settle();
    }
    expect(began().slice(before)).toEqual(ids);
  });
});
