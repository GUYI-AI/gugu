import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import { createFoldClient, FOLD_TOO_LARGE, FOLD_WORKER_RESOURCE_LIMITS, type FoldClient } from './fold-client';
import type { FoldRequest } from './fold';

const clients: FoldClient[] = [];
afterEach(async () => { while (clients.length) await clients.pop()!.dispose(); });

const input = (sessionId: string): FoldRequest => ({ sessionId, checkpoint: sessionId,
  locator: { harness: 'claude', providerSessionId: sessionId, roots: [] } });

class FakeWorker extends EventEmitter {
  postMessage = vi.fn();
  terminate = vi.fn(async () => 0);
  ref = vi.fn();
  unref = vi.fn();
}

it('keeps queued folds out of the worker until the active checkpoint has finished', async () => {
  const worker = new FakeWorker();
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), () => worker as unknown as Worker, info);
  clients.push(client);
  const first = client.fold(input('first'));
  const second = client.fold(input('second'));
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  worker.emit('message', { id: 1, started: { fileBytes: 1416465370, at: Date.now() } });
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold started', expect.objectContaining({ sessionId: 'first', fileBytes: 1416465370 }));
  worker.emit('message', { id: 1, archive: null });
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  worker.emit('message', { id: 1, complete: true });
  await expect(first).resolves.toBeNull();
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ sessionId: 'first', success: true, durationMs: expect.any(Number) }));
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  worker.emit('message', { id: 2, warning: 'checkpoint not written: denied' });
  worker.emit('message', { id: 2, archive: null });
  worker.emit('message', { id: 2, complete: true });
  await expect(second).resolves.toBeNull();
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ sessionId: 'second', success: false, checkpointFailed: true }));
});

it('rejects only the active fold on OOM, drops partial turns, and starts queued work on a new worker', async () => {
  const old = new FakeWorker(), fresh = new FakeWorker();
  const spawn = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(fresh);
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), spawn, info);
  clients.push(client);
  const failed = expect(client.fold(input('large'))).rejects.toMatchObject({ code: FOLD_TOO_LARGE });
  const healthy = client.fold(input('healthy'));
  old.emit('message', { id: 1, started: { fileBytes: 1416465370, at: Date.now() } });
  old.emit('message', { id: 1, head: { parser: { transcript: { committed: [] } } }, turns: 1 });
  old.emit('error', Object.assign(new Error('Worker out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
  await failed;
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ sessionId: 'large', fileBytes: 1416465370, success: false, errorCode: FOLD_TOO_LARGE }));
  expect(old.terminate).toHaveBeenCalledOnce();
  expect(fresh.postMessage).toHaveBeenCalledWith({ id: 2, request: input('healthy') });
  old.emit('exit', 1);
  fresh.emit('message', { id: 2, archive: null });
  fresh.emit('message', { id: 2, complete: true });
  await expect(healthy).resolves.toBeNull();
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('does not resolve a partially transferred archive when its worker exits', async () => {
  const worker = new FakeWorker();
  const client = createFoldClient(vi.fn(), () => worker as unknown as Worker);
  clients.push(client);
  const result = expect(client.fold(input('interrupted'))).rejects.toThrow('exited');
  worker.emit('message', { id: 1, head: { parser: { transcript: { committed: [] } } }, turns: 2 });
  worker.emit('message', { id: 1, turns: [{ id: 'one', items: [] }] });
  worker.emit('exit', 1);
  await result;
});

it('contains a real worker heap OOM and completes a subsequent request on its replacement', async () => {
  let started = 0;
  const info = vi.fn();
  const client = createFoldClient(vi.fn(), () => new Worker(`
    const { parentPort } = require('node:worker_threads');
    parentPort.on('message', ({ id }) => {
      parentPort.postMessage({ id, started: { fileBytes: 1416465370, at: Date.now() } });
      if (${++started} === 1) {
        const held = []; for (;;) held.push(new Array(65536).fill(id));
      }
      parentPort.postMessage({ id, archive: null });
      parentPort.postMessage({ id, complete: true });
    });
  `, { eval: true, resourceLimits: { ...FOLD_WORKER_RESOURCE_LIMITS, maxOldGenerationSizeMb: 32 } }), info);
  clients.push(client);
  const large = expect(client.fold(input('large'))).rejects.toMatchObject({ code: FOLD_TOO_LARGE });
  const small = client.fold(input('small'));
  await large;
  await expect(small).resolves.toBeNull();
  expect(started).toBe(2);
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ sessionId: 'large', success: false, errorCode: FOLD_TOO_LARGE }));
  expect(info).toHaveBeenCalledWith('sessionTimeline: fold finished', expect.objectContaining({ sessionId: 'small', success: true }));
});

it('does not start another worker after disposal', async () => {
  const spawn = vi.fn();
  const client = createFoldClient(vi.fn(), spawn);
  await client.dispose();
  await expect(client.fold(input('closed'))).rejects.toThrow('shutting down');
  expect(spawn).not.toHaveBeenCalled();
});

it('removes only its worker scratch after OOM, once termination has completed', async () => {
  let scratch = '';
  const worker = new FakeWorker();
  const client = createFoldClient(vi.fn(), directory => {
    scratch = directory; mkdirSync(directory); writeFileSync(join(directory, 'index.sqlite'), 'private metadata');
    return worker as unknown as Worker;
  });
  clients.push(client);
  const failed = expect(client.fold(input('scratch'))).rejects.toMatchObject({ code: FOLD_TOO_LARGE });
  worker.emit('error', Object.assign(new Error('out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
  await failed; await client.dispose();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(existsSync(scratch)).toBe(false);
});
