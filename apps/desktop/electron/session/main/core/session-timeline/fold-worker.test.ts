import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FoldRequest } from './fold';
import type { FoldLane } from './fold-schedule';

// The process's port to its parent and its folds are fakes: each fold waits until the test lets it finish, then its write
// until the test lets that finish too, so the test sees which folds are running at every point.
const port = vi.hoisted(() => {
  const listeners: Array<(message: unknown) => void> = [];
  return { onMessage: (listener: (message: unknown) => void) => { listeners.push(listener); return () => {}; },
    onDisconnect: () => () => {}, emit: (_event: 'message', message: unknown) => listeners.forEach((listener) => listener(message)), send: () => {} };
});
const folds = vi.hoisted(() => [] as Array<{ session: string; request: FoldRequest; finish(): void; written(): void; writing: boolean }>);
vi.mock('@gugu/session-wire/util/process-runtime', () => ({ resolveParentPort: () => port }));
vi.mock('./fold', () => ({
  openFold: (request: FoldRequest) => new Promise((resolve) => {
    const entry = { session: request.sessionId, request, writing: false, finish: () => {}, written: () => {} };
    // A fold with nothing in it yet, as a feed reads one.
    const fold = { dispose: () => {}, subscribe: () => () => {}, tail: () => [],
      questions: () => new Map(), journalLines: () => [], epoch: 'e', storedCount: 0, lostCount: 0, segmentEnds: () => [],
      recentActions: () => [], agents: [], awaiting: () => [], lineage: () => [], missingRefs: () => [] };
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

  it('attaches a later open of a live session to its fold, whatever record the open names (the journal names them)', async () => {
    const request = (providerSessionId: string) => ({ sessionId: 'moved', checkpoint: '/archive/moved.json', turns: '/archive/moved.turns',
      journalPrimary: true, journal: { harness: 'gugu', providerSessionId: 'moved', roots: [] },
      locator: { harness: 'codex', providerSessionId, roots: ['/codex/sessions'] } });
    port.emit('message', { id: ++id, open: request('thread-a') });
    await settle();
    const live = folds.at(-1)!;
    live.finish();
    await settle();
    live.written();
    await settle();

    port.emit('message', { id: ++id, open: request('thread-b') });
    await settle();
    expect(folds.filter((fold) => fold.session === 'moved')).toHaveLength(1);
  });
});
