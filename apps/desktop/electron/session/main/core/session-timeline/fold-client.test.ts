import { describe, expect, it, vi } from 'vitest';
import type { ManagedProcess, ManagedProcessExit, ProcessHost, ProcessSpec, StdioStream } from '@gugu/session-wire/process';
import type { FoldRequest } from './fold';
import type { FoldMessage, FoldReply } from './fold-protocol';

vi.mock('@main/db/path', () => ({ resolveDatabasePath: () => '/data/gugu.db' }));
const { createFoldClient, FoldProcessError } = await import('./fold-client');

/** A fold process as the host starts it: the test answers what it is sent, and ends it. */
function fakeHost() {
  const started: Array<{ spec: ProcessSpec; sent: FoldMessage[]; reply(reply: FoldReply): void; stderr(text: string): void; error(error: Error): void;
    exit(exit: ManagedProcessExit): void; disposed: boolean; gone: boolean }> = [];
  let refuse: Error | null = null;
  const host: ProcessHost = {
    async spawn(spec) {
      if (refuse) { const error = refuse; refuse = null; throw error; }
      const listeners = { message: [] as Array<(message: unknown) => void>, exit: [] as Array<(exit: ManagedProcessExit) => void>,
        stdio: [] as Array<(stream: StdioStream, chunk: string) => void>, error: [] as Array<(error: Error) => void> };
      const one = { spec, sent: [] as FoldMessage[], disposed: false, gone: false,
        reply: (reply: FoldReply) => listeners.message.forEach((cb) => cb(reply)),
        stderr: (text: string) => listeners.stdio.forEach((cb) => cb('stderr', text)),
        error: (error: Error) => listeners.error.forEach((cb) => cb(error)),
        exit: (exit: ManagedProcessExit) => listeners.exit.forEach((cb) => cb(exit)) };
      started.push(one);
      const child: ManagedProcess = {
        pid: 1000 + started.length,
        // Gone: the supervisor let go of it (`handleExit`) and has not said its exit yet.
        send: (message) => { if (one.gone) throw new Error('Managed process is not running'); one.sent.push(message as FoldMessage); },
        onMessage: (cb) => { listeners.message.push(cb); return () => {}; },
        onExit: (cb) => { listeners.exit.push(cb); return () => {}; },
        onStdio: (cb) => { listeners.stdio.push(cb); return () => {}; },
        onError: (cb) => { listeners.error.push(cb); return () => {}; },
        dispose: async () => { one.disposed = true; },
      };
      return child;
    },
  };
  return { host, started, refuseNextSpawn: (error: Error) => { refuse = error; } };
}

const request = (sessionId: string): FoldRequest => ({ sessionId, checkpoint: `/archive/${sessionId}.json`, turns: `/archive/${sessionId}.turns`,
  locator: { harness: 'claude', providerSessionId: sessionId, roots: [] }, journal: null });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the fold process', () => {
  it('is started on first use with the host database, and answers what it is asked', async () => {
    const { host, started } = fakeHost();
    const client = createFoldClient(() => {}, undefined, host);
    const folded = client.fold(request('a'), 'index');
    await settle();
    expect(started).toHaveLength(1);
    expect(started[0]!.spec).toMatchObject({ supervision: { restart: 'never' }, env: expect.objectContaining({ GUGU_FOLD_DATABASE: '/data/gugu.db' }) });
    const asked = started[0]!.sent[0] as Extract<FoldMessage, { fold: FoldRequest }>;
    expect(asked.fold.sessionId).toBe('a');
    started[0]!.reply({ id: asked.id, folded: true });
    await expect(folded).resolves.toBeUndefined();
  });

  it('a fold that failed on a journal out of reach rejects with that error, its link kept', async () => {
    const { host, started } = fakeHost();
    const client = createFoldClient(() => {}, undefined, host);
    const folded = client.fold(request('a'), 'index');
    await settle();
    const asked = started[0]!.sent[0] as Extract<FoldMessage, { fold: FoldRequest }>;
    started[0]!.reply({ id: asked.id, error: { name: 'JournalUnreachableError', message: 'cannot be reached', link: '/disk/journal' } });
    await expect(folded).rejects.toMatchObject({ name: 'JournalUnreachableError', message: 'cannot be reached', link: '/disk/journal' });
  });

  it('ending (out of memory: an error, then its exit) fails what it was asked and the feeds it kept, says which sessions and why, and the next request starts another', async () => {
    const { host, started } = fakeHost();
    const warnings: Array<[string, Record<string, unknown>]> = [];
    const client = createFoldClient((message, detail) => warnings.push([message, detail]), undefined, host);
    // A session kept live, and another being folded when the process ends.
    const failures: Error[] = [];
    const opening = client.open(request('live'), { failed: (error) => failures.push(error) });
    await settle();
    const open = started[0]!.sent[0] as Extract<FoldMessage, { open: FoldRequest }>;
    started[0]!.reply({ id: open.id, opened: { feed: 7, change: { reset: 'source_replaced' }, epoch: 'e', storedCount: 0, lostCount: 0, segmentEnds: [], order: [],
      turns: [], questions: [], recentActions: [], agents: [], awaiting: false, lineage: null, missing: [], partial: [] } });
    await opening;
    const folding = client.fold(request('big'), 'open');
    await settle();
    const fold = started[0]!.sent[1] as Extract<FoldMessage, { fold: FoldRequest }>;
    started[0]!.reply({ id: fold.id, began: true });
    const queued = client.fold(request('queued'), 'index');
    started[0]!.stderr('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n');
    // Electron's utility process says a V8 fatal error before it exits: said as it comes, and the process is not ended by it.
    started[0]!.error(new Error('V8 FatalError'));
    await settle();
    expect(started[0]!.disposed).toBe(false);
    expect(warnings).toContainEqual(['sessionTimeline: fold process error', expect.objectContaining({ folding: [{ sessionId: 'big', fileBytes: null }, { sessionId: 'queued', fileBytes: null }] })]);
    started[0]!.exit({ code: null, signal: 'SIGABRT', willRestart: false });

    // Who it was reading is said to everyone it failed: `live` was only kept, `queued` had not started.
    await expect(folding).rejects.toMatchObject({ name: 'FoldProcessError', reading: ['big'] });
    await expect(queued).rejects.toMatchObject({ name: 'FoldProcessError', reading: ['big'] });
    expect(failures).toMatchObject([{ name: 'FoldProcessError', reading: ['big'] }]);
    expect(started[0]!.disposed).toBe(true);
    expect(warnings).toContainEqual(['sessionTimeline: fold process ended', expect.objectContaining({
      signal: 'SIGABRT', errors: ['Error: V8 FatalError'], folding: [{ sessionId: 'big', fileBytes: null }, { sessionId: 'queued', fileBytes: null }], open: ['live'],
      stderr: expect.stringContaining('JavaScript heap out of memory'),
    })]);

    const again = client.fold(request('big'), 'open');
    await settle();
    expect(started).toHaveLength(2);
    const asked = started[1]!.sent[0] as Extract<FoldMessage, { fold: FoldRequest }>;
    started[1]!.reply({ id: asked.id, folded: true });
    await expect(again).resolves.toBeUndefined();
  });

  it('a request sent while it is going (its exit not yet said) fails alone, and its exit still fails what it held', async () => {
    const { host, started } = fakeHost();
    const warnings: string[] = [];
    const client = createFoldClient((message) => warnings.push(message), undefined, host);
    const failures: Error[] = [];
    const opening = client.open(request('live'), { failed: (error) => failures.push(error) });
    await settle();
    const open = started[0]!.sent[0] as Extract<FoldMessage, { open: FoldRequest }>;
    started[0]!.reply({ id: open.id, opened: { feed: 7, change: { reset: 'source_replaced' }, epoch: 'e', storedCount: 0, lostCount: 0, segmentEnds: [], order: [],
      turns: [], questions: [], recentActions: [], agents: [], awaiting: false, lineage: null, missing: [], partial: [] } });
    await opening;
    const folding = client.fold(request('big'), 'open');
    await settle();
    // The process died: the supervisor clears its handle first (a send throws), and says its exit only after an await.
    started[0]!.gone = true;
    const late = client.fold(request('late'), 'index');
    await expect(late).rejects.toBeInstanceOf(FoldProcessError);
    started[0]!.exit({ code: null, signal: 'SIGABRT', willRestart: false });
    await expect(folding).rejects.toBeInstanceOf(FoldProcessError);
    expect(failures).toHaveLength(1);
    expect(started[0]!.disposed).toBe(true);
    expect(warnings).toContain('sessionTimeline: fold process ended');
    // One process at a time: the refused send did not start another.
    expect(started).toHaveLength(1);
  });

  // Each process numbers its feeds from 1: a feed let go of after its process ended has the number of another session's.
  it('a feed of a process that ended says nothing to the next one, whose feed of that number stays open', async () => {
    const { host, started } = fakeHost();
    const client = createFoldClient(() => {}, undefined, host);
    const opened = (feed: number) => ({ feed, change: { reset: 'source_replaced' as const }, epoch: 'e', storedCount: 0, lostCount: 0, segmentEnds: [], order: [],
      turns: [], questions: [], recentActions: [], agents: [], awaiting: false, lineage: null, missing: [], partial: [] });
    const open = async (process: number, sessionId: string) => {
      const opening = client.open(request(sessionId), { failed: () => {} });
      await settle();
      started[process]!.reply({ id: (started[process]!.sent.at(-1) as { id: number }).id, opened: opened(1) });
      return opening;
    };
    const old = await open(0, 'a');
    started[0]!.exit({ code: null, signal: 'SIGABRT', willRestart: false });
    const next = await open(1, 'b');
    const changes: unknown[] = [];
    next.subscribe((change) => changes.push(change));

    const read = expect(old.segment(0)).rejects.toBeInstanceOf(FoldProcessError);
    const closed = old.dispose();
    await settle();
    expect(started[1]!.sent).toHaveLength(1);
    await Promise.all([read, closed]);
    started[1]!.reply({ feed: 1, push: { ...opened(1), change: {} } });
    expect(changes).toHaveLength(1);
  });

  it('a process that never started fails its requests, and the next request starts one', async () => {
    const { host, started, refuseNextSpawn } = fakeHost();
    const client = createFoldClient(() => {}, undefined, host);
    refuseNextSpawn(new Error('spawn ENOENT'));
    await expect(client.fold(request('a'), 'index')).rejects.toBeInstanceOf(FoldProcessError);
    const again = client.fold(request('a'), 'index');
    await settle();
    expect(started).toHaveLength(1);
    const asked = started[0]!.sent[0] as Extract<FoldMessage, { fold: FoldRequest }>;
    started[0]!.reply({ id: asked.id, folded: true });
    await expect(again).resolves.toBeUndefined();
  });
});
