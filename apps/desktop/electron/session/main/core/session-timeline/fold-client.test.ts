import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { createFoldClient, type FoldClient } from './fold-client';
import type { FoldRequest } from './fold';

const clients: FoldClient[] = [];
afterEach(async () => { while (clients.length) await clients.pop()!.dispose(); });

const input = (sessionId: string): FoldRequest => ({ sessionId, userData: '/display',
  locator: { harness: 'claude', providerSessionId: sessionId, roots: [] } });

const head: DisplayHead = {
  format: 1, generation: 1, epoch: 'record', turnCount: 21, currentSegment: 1, sourceBytes: 20, resume: null,
  source: { harness: 'claude', providerSessionId: 'record', path: '/record', inode: 1, bytes: 20, mtimeMs: 1 },
  state: { data: null, turnIndexBase: 21, seq: 1, lastAt: null, lastBoundaryMessageId: null },
};

class FakeWorker extends EventEmitter {
  postMessage = vi.fn();
  terminate = vi.fn(async () => 0);
  ref = vi.fn();
  unref = vi.fn();
}

it('posts concurrent prepares and settles their heads and logs by request even out of order', async () => {
  const worker = new FakeWorker();
  const info = vi.fn();
  const warn = vi.fn();
  const client = createFoldClient(warn, () => worker as unknown as Worker, info);
  clients.push(client);
  const first = client.fold(input('first'));
  const second = client.fold(input('second'));
  expect(worker.postMessage.mock.calls).toEqual([[{ id: 1, request: input('first') }], [{ id: 2, request: input('second') }]]);
  const sentAt = Date.now();
  worker.emit('message', { id: 1, started: { fileBytes: 1416465370, at: sentAt } });
  worker.emit('message', { id: 2, started: { fileBytes: 45, at: sentAt } });
  worker.emit('message', { id: 2, warning: 'checkpoint not written: denied' });
  const secondHead = { ...head, epoch: 'second' };
  worker.emit('message', { id: 2, head: secondHead });
  await expect(second).resolves.toEqual(secondHead);
  expect(worker.unref).toHaveBeenCalledTimes(1);
  worker.emit('message', { id: 1, head });
  await expect(first).resolves.toEqual(head);
  expect(worker.unref).toHaveBeenCalledTimes(2);
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold started', { requestId: 1, sessionId: 'first',
    fileBytes: 1416465370, workerStartedAt: sentAt });
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 2, sessionId: 'second',
    fileBytes: 45, success: false, checkpointFailed: true }));
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 1, sessionId: 'first',
    success: true, durationMs: expect.any(Number) }));
  expect(warn).toHaveBeenCalledWith('sessionTimeline: fold thread', { requestId: 2, sessionId: 'second', warning: 'checkpoint not written: denied' });
});

it('rejects only the matching request when the worker returns a read error', async () => {
  const worker = new FakeWorker();
  const client = createFoldClient(vi.fn(), () => worker as unknown as Worker);
  clients.push(client);
  const failed = expect(client.fold(input('missing'))).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
  const healthy = client.fold(input('healthy'));
  worker.emit('message', { id: 1, error: { name: 'SessionRecordNotFoundError', message: 'missing record' } });
  worker.emit('message', { id: 2, head });
  await failed;
  await expect(healthy).resolves.toEqual(head);
  expect(worker.terminate).not.toHaveBeenCalled();
});

it('propagates the original worker failure to in-flight requests and permits a new request', async () => {
  const old = new FakeWorker(), fresh = new FakeWorker();
  const spawn = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(fresh);
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), spawn, info);
  clients.push(client);
  const error = Object.assign(new Error('Worker out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' });
  const first = expect(client.fold(input('large'))).rejects.toBe(error);
  const second = expect(client.fold(input('other'))).rejects.toBe(error);
  old.emit('message', { id: 1, started: { fileBytes: 1416465370, at: Date.now() } });
  old.emit('error', error);
  await Promise.all([first, second]);
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 1, sessionId: 'large',
    fileBytes: 1416465370, success: false, errorCode: error.code }));
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ requestId: 2, sessionId: 'other',
    started: false, success: false, errorCode: error.code }));
  expect(old.terminate).toHaveBeenCalledOnce();
  const healthy = client.fold(input('healthy'));
  expect(fresh.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 3, request: input('healthy') });
  old.emit('exit', 1);
  fresh.emit('message', { id: 3, head });
  await expect(healthy).resolves.toEqual(head);
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('rejects if the worker exits before delivering the head', async () => {
  const worker = new FakeWorker();
  const client = createFoldClient(vi.fn(), () => worker as unknown as Worker);
  clients.push(client);
  const result = expect(client.fold(input('interrupted'))).rejects.toThrow('exited');
  worker.emit('exit', 1);
  await result;
});

it('does not start another worker after disposal', async () => {
  const spawn = vi.fn();
  const client = createFoldClient(vi.fn(), spawn);
  await client.dispose();
  await expect(client.fold(input('closed'))).rejects.toThrow('shutting down');
  expect(spawn).not.toHaveBeenCalled();
});

it('sends reclaim work to a dedicated worker without delaying other session replies', async () => {
  const fold = new FakeWorker(), collector = new FakeWorker();
  const warn = vi.fn();
  const client = createFoldClient(warn, () => fold as unknown as Worker, undefined, () => collector as unknown as Worker);
  clients.push(client);
  const first = client.fold(input('first'));
  fold.emit('message', { id: 1, head });
  await expect(first).resolves.toEqual(head);
  const collected = { userData: '/display', sessionId: 'first' };
  fold.emit('message', { maintenance: collected });
  expect(collector.postMessage).toHaveBeenCalledExactlyOnceWith({ maintenance: collected });
  const second = client.fold(input('second'));
  expect(fold.postMessage).toHaveBeenLastCalledWith({ id: 2, request: input('second') });
  collector.emit('message', { maintenance: collected, error: 'reclaim failed' });
  fold.emit('message', { id: 2, head });
  await expect(second).resolves.toEqual(head);
  expect(warn).toHaveBeenCalledWith('sessionTimeline: display maintenance failed', { sessionId: 'first', error: 'reclaim failed' });
  await client.dispose();
  expect(fold.terminate).toHaveBeenCalledOnce();
  expect(collector.terminate).toHaveBeenCalledOnce();
});
