import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { createFoldClient, type FoldAdmission, type FoldClient } from './fold-client';
import { FOLD_HEAP_MARGIN_BYTES, foldHeapQuota, foldThreadCount } from './fold-admission';
import type { FoldPriority, FoldRequest } from './fold';

const clients: FoldClient[] = [];
afterEach(async () => { while (clients.length) await clients.pop()!.dispose(); });

const input = (sessionId: string, priority?: FoldPriority): FoldRequest => ({ sessionId, userData: '/display',
  locator: { harness: 'claude', providerSessionId: sessionId, roots: [] }, ...(priority ? { priority } : {}) });

const head: DisplayHead = {
  format: 1, generation: 1, epoch: 'record', turnCount: 21, currentSegment: 1, sourceBytes: 20, resume: null,
  source: { harness: 'claude', providerSessionId: 'record', path: '/record', inode: 1, bytes: 20, mtimeMs: 1 },
  state: { data: null, turnIndexBase: 21, seq: 1, lastAt: null, lastBoundaryMessageId: null },
};

const GB = 1024 ** 3;

class FakeWorker extends EventEmitter {
  used = 0;
  postMessage = vi.fn();
  terminate = vi.fn(async () => 0);
  ref = vi.fn();
  unref = vi.fn();
  getHeapStatistics = vi.fn(async () => ({ used_heap_size: this.used }));
  /** The id of the fold this thread is running (one at a time). */
  get running(): number | undefined { return this.postMessage.mock.lastCall?.[0]?.id; }
}

/** Spawns fresh fake threads and lets a test fix estimates and the main thread's heap. */
function pool(options: { threads?: number; estimates?: Record<string, number>; limit?: number; mainUsed?: number } = {}) {
  const workers: FakeWorker[] = [];
  const spawn = vi.fn(() => { const worker = new FakeWorker(); workers.push(worker); return worker as unknown as Worker; });
  const heap = { limit: options.limit ?? 4.4 * GB, mainUsed: options.mainUsed ?? 1 * GB };
  const admission: FoldAdmission = {
    threads: options.threads ?? 2,
    estimate: vi.fn(async (request: FoldRequest) => options.estimates?.[request.sessionId] ?? 0),
    mainHeap: () => heap,
  };
  return { workers, spawn, heap, admission };
}

/** Admission reads heaps and estimates asynchronously; let those promises settle. */
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

describe('foldHeapQuota', () => {
  it('is the shared heap limit minus every thread’s used heap minus the margin', () => {
    expect(foldHeapQuota({ limit: 4.4 * GB, mainUsed: 2 * GB, workerUsed: [0.5 * GB, 0.25 * GB] }, 0.5 * GB))
      .toBeCloseTo(1.15 * GB);
    expect(foldHeapQuota({ limit: 4 * GB, mainUsed: 1 * GB, workerUsed: [] })).toBe(3 * GB - FOLD_HEAP_MARGIN_BYTES);
  });

  it('runs 2 to 4 threads by core count', () => {
    expect([1, 4, 6, 8, 32].map(foldThreadCount)).toEqual([2, 2, 3, 4, 4]);
  });
});

it('runs folds of different sessions on separate threads and settles their heads and logs by request', async () => {
  const { workers, spawn, admission } = pool();
  const info = vi.fn();
  const warn = vi.fn();
  const client = createFoldClient(warn, spawn, info, undefined, admission);
  clients.push(client);
  const first = client.fold(input('first'));
  const second = client.fold(input('second'));
  await settle();
  expect(workers).toHaveLength(2);
  expect(workers[0]!.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 1, request: input('first') });
  expect(workers[1]!.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, request: input('second') });
  const sentAt = Date.now();
  workers[0]!.emit('message', { id: 1, started: { fileBytes: 1416465370, at: sentAt } });
  workers[1]!.emit('message', { id: 2, started: { fileBytes: 45, at: sentAt } });
  workers[1]!.emit('message', { id: 2, warning: 'checkpoint not written: denied' });
  const secondHead = { ...head, epoch: 'second' };
  workers[1]!.emit('message', { id: 2, head: secondHead });
  await expect(second).resolves.toEqual(secondHead);
  expect(workers[1]!.unref).toHaveBeenCalledTimes(2);
  workers[0]!.emit('message', { id: 1, head });
  await expect(first).resolves.toEqual(head);
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold started', { requestId: 1, sessionId: 'first',
    fileBytes: 1416465370, workerStartedAt: sentAt });
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 2, sessionId: 'second',
    fileBytes: 45, success: false, checkpointFailed: true }));
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 1, sessionId: 'first',
    success: true, durationMs: expect.any(Number) }));
  expect(warn).toHaveBeenCalledWith('sessionTimeline: fold thread', { requestId: 2, sessionId: 'second', warning: 'checkpoint not written: denied' });
});

it('rejects only the matching request when a thread returns a read error', async () => {
  const { workers, spawn, admission } = pool();
  const client = createFoldClient(vi.fn(), spawn, undefined, undefined, admission);
  clients.push(client);
  const failed = expect(client.fold(input('missing'))).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
  const healthy = client.fold(input('healthy'));
  await settle();
  workers[0]!.emit('message', { id: 1, error: { name: 'SessionRecordNotFoundError', message: 'missing record' } });
  workers[1]!.emit('message', { id: 2, head });
  await failed;
  await expect(healthy).resolves.toEqual(head);
  expect(workers[0]!.terminate).not.toHaveBeenCalled();
});

it('a failed thread rejects only its own fold; the others finish and a new fold gets a fresh thread', async () => {
  const { workers, spawn, admission } = pool();
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), spawn, info, undefined, admission);
  clients.push(client);
  const error = Object.assign(new Error('Worker out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' });
  const large = expect(client.fold(input('large'))).rejects.toBe(error);
  const other = client.fold(input('other'));
  await settle();
  workers[0]!.emit('message', { id: 1, started: { fileBytes: 1416465370, at: Date.now() } });
  workers[0]!.emit('error', error);
  await large;
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 1, sessionId: 'large',
    fileBytes: 1416465370, success: false, errorCode: error.code }));
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  workers[1]!.emit('message', { id: 2, head });
  await expect(other).resolves.toEqual(head);
  const healthy = client.fold(input('healthy'));
  await settle();
  expect(workers).toHaveLength(3);
  expect(workers[2]!.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 3, request: input('healthy') });
  workers[0]!.emit('exit', 1);
  workers[2]!.emit('message', { id: 3, head });
  await expect(healthy).resolves.toEqual(head);
});

it('rejects if the thread exits before delivering the head', async () => {
  const { workers, spawn, admission } = pool();
  const client = createFoldClient(vi.fn(), spawn, undefined, undefined, admission);
  clients.push(client);
  const result = expect(client.fold(input('interrupted'))).rejects.toThrow('exited');
  workers[0]!.emit('exit', 1);
  await result;
});

it('does not start another thread after disposal, and rejects folds still waiting', async () => {
  const { workers, spawn, admission } = pool({ threads: 1 });
  const client = createFoldClient(vi.fn(), spawn, undefined, undefined, admission);
  const running = expect(client.fold(input('running'))).rejects.toThrow('shutting down');
  const waiting = expect(client.fold(input('waiting'))).rejects.toThrow('shutting down');
  await settle();
  await client.dispose();
  await Promise.all([running, waiting]);
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  await expect(client.fold(input('closed'))).rejects.toThrow('shutting down');
  expect(spawn).toHaveBeenCalledOnce();
});

it('starts waiting folds in priority order: viewing, then opened, then background', async () => {
  const { workers, spawn, admission } = pool({ threads: 1 });
  const client = createFoldClient(vi.fn(), spawn, undefined, undefined, admission);
  clients.push(client);
  const folds = [client.fold(input('first', 'background')), client.fold(input('restore', 'background')),
    client.fold(input('opened')), client.fold(input('viewing', 'viewing'))];
  const order: string[] = [];
  for (let id = 1; id <= 4; id++) {
    await settle();
    const message = workers[0]!.postMessage.mock.lastCall![0] as { id: number; request: FoldRequest };
    order.push(message.request.sessionId);
    workers[0]!.emit('message', { id: message.id, head });
  }
  await Promise.all(folds);
  expect(order).toEqual(['first', 'viewing', 'opened', 'restore']);
});

it('keeps a fold waiting while its estimate does not fit what the running folds leave of the quota', async () => {
  // quota = 4.4 − 2 (main) − 0.25 (running thread) − margin; the running fold may still grow to 1 GB.
  const { workers, spawn, admission, heap } = pool({ mainUsed: 2 * GB,
    estimates: { running: 1 * GB, large: 1.2 * GB, small: 0.1 * GB } });
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), spawn, info, undefined, admission);
  clients.push(client);
  const running = client.fold(input('running'));
  await settle();
  workers[0]!.used = 0.25 * GB;
  const large = client.fold(input('large'));
  const small = client.fold(input('small'));
  await settle();
  const quota = foldHeapQuota({ ...heap, workerUsed: [0.25 * GB] });
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold waiting for heap', { requestId: 2, sessionId: 'large',
    estimateBytes: 1.2 * GB, quotaBytes: quota, availableBytes: quota - 0.75 * GB, running: 1 });
  // The smaller fold behind it does not pass it.
  expect(workers).toHaveLength(1);
  workers[0]!.emit('message', { id: 1, head });
  await running;
  await settle();
  // Alone, the large fold starts; the small one fits beside it.
  expect(workers[0]!.running).toBe(2);
  expect(workers[1]!.running).toBe(3);
  workers[0]!.emit('message', { id: 2, head });
  workers[1]!.emit('message', { id: 3, head });
  await Promise.all([large, small]);
});

it('always starts one fold when nothing runs, however large or unknown its estimate and however full the heap', async () => {
  const { workers, spawn, admission } = pool({ mainUsed: 5 * GB, estimates: { huge: Infinity, next: 1 } });
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), spawn, info, undefined, admission);
  clients.push(client);
  const huge = client.fold(input('huge'));
  expect(workers[0]!.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 1, request: input('huge') });
  const next = client.fold(input('next'));
  await settle();
  expect(workers).toHaveLength(1);
  workers[0]!.emit('message', { id: 1, head });
  await huge;
  await settle();
  expect(workers[0]!.running).toBe(2);
  workers[0]!.emit('message', { id: 2, head });
  await next;
});

it('sends reclaim work to a dedicated worker without delaying other session replies', async () => {
  const { workers, spawn, admission } = pool({ threads: 1 });
  const collector = new FakeWorker();
  const warn = vi.fn();
  const client = createFoldClient(warn, spawn, undefined, () => collector as unknown as Worker, admission);
  clients.push(client);
  const first = client.fold(input('first'));
  const fold = workers[0]!;
  fold.emit('message', { id: 1, head });
  await expect(first).resolves.toEqual(head);
  const collected = { userData: '/display', sessionId: 'first' };
  fold.emit('message', { maintenance: collected });
  expect(collector.postMessage).toHaveBeenCalledExactlyOnceWith({ maintenance: collected });
  const second = client.fold(input('second'));
  await settle();
  expect(fold.postMessage).toHaveBeenLastCalledWith({ id: 2, request: input('second') });
  collector.emit('message', { maintenance: collected, error: 'reclaim failed' });
  fold.emit('message', { id: 2, head });
  await expect(second).resolves.toEqual(head);
  expect(warn).toHaveBeenCalledWith('sessionTimeline: display maintenance failed', { sessionId: 'first', error: 'reclaim failed' });
  await client.dispose();
  expect(fold.terminate).toHaveBeenCalledOnce();
  expect(collector.terminate).toHaveBeenCalledOnce();
});
