import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fork: vi.fn(), warn: vi.fn() }));
vi.mock('@gugu/core/local/childProcess', () => ({ fork: mocks.fork }));
vi.mock('@main/lib/logger', () => ({ log: { warn: mocks.warn } }));
vi.mock('../../worker-manifest', () => ({ desktopWorkerPath: () => '/worker.cjs' }));
import { readCodexTasks, verifyCodexTaskFiles } from './codex-task-process';

let child: EventEmitter & { send: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; stderr: { resume: () => void } };
beforeEach(() => {
  vi.clearAllMocks();
  child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, send: vi.fn(), kill: vi.fn(), stderr: Object.assign(new EventEmitter(), { resume() {} }) });
  mocks.fork.mockReturnValue(child);
});

it.each(['exit', 'invalid-reply', 'spawn'] as const)('codes a %s failure and logs the complete source root', async kind => {
  const request = readCodexTasks('/private/source', new AbortController().signal);
  if (kind === 'spawn') child.emit('error', new Error('spawn /private/worker EACCES'));
  if (kind === 'invalid-reply') child.emit('message', { invalid: true });
  child.emit('close', kind === 'exit' ? 1 : 0);
  await expect(request).rejects.toThrow(/^codex-import-source-unreadable:$/);
  expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ sourceRoot: '/private/source' }));
});

it('propagates cancellation without turning it into a read failure', async () => {
  const controller = new AbortController();
  const reason = new Error('Cancelled by caller');
  const request = readCodexTasks('/private/source', controller.signal);
  controller.abort(reason);
  expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  child.emit('close', null);
  await expect(request).rejects.toBe(reason);
  expect(mocks.warn).not.toHaveBeenCalled();
});

it('ends a hung worker without waiting for close and ignores a late reply', async () => {
  vi.useFakeTimers();
  try {
    const request = readCodexTasks('/source', new AbortController().signal).catch(error => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expect(await request).toMatchObject({ message: 'codex-import-source-unreadable:' });
    child.emit('close', 0);
    expect(mocks.warn).toHaveBeenCalledOnce();
    expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ timeoutMs: 30_000 }));
  } finally { vi.useRealTimers(); }
});

it('delivers a verified batch before close and reaps a child that stays alive', async () => {
  vi.useFakeTimers();
  try {
    const answer = { conflicts: ['task'], selected: {} };
    const rows = [{ id: 'task', files: [{}] }] as Parameters<typeof verifyCodexTaskFiles>[1];
    const result = verifyCodexTaskFiles('/managed', rows, new AbortController().signal).catch(error => error);
    child.emit('message', answer);
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toEqual(answer);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    child.emit('close', null);
    expect(await result).toEqual(answer);
    expect(mocks.warn).not.toHaveBeenCalledWith('[codex-task-import] Source worker failed', expect.anything());
  } finally { vi.useRealTimers(); }
});

it('rejects a verification reply with a missing file identity before close', async () => {
  const rows = [{ id: 'task', files: [{ stamp: 'original' }] }] as Parameters<typeof verifyCodexTaskFiles>[1];
  const result = verifyCodexTaskFiles('/managed', rows, new AbortController().signal).catch(error => error);
  child.emit('message', { conflicts: [], selected: { task: [{ relativePath: 'sessions/task.jsonl' }] } });
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  child.emit('close', 0);
  expect(await result).toMatchObject({ message: 'codex-import-source-unreadable:' });
});

it('reaps a child when the host exits during the grace period', async () => {
  const listeners = new Set(process.listeners('exit'));
  const result = readCodexTasks('/source', new AbortController().signal);
  child.emit('message', { status: 'ready', indexed: 0, pending: 0, missing: 0, invalid: 0, blocked: [], rows: [] });
  const cleanup = process.listeners('exit').find(listener => !listeners.has(listener));
  cleanup?.(0);
  child.emit('close', null);
  await expect(result).resolves.toHaveProperty('status', 'ready');
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(new Set(process.listeners('exit'))).toEqual(listeners);
});

it('does not kill a worker that exited after a complete scan', async () => {
  vi.useFakeTimers();
  try {
    const scan = { status: 'ready', indexed: 0, pending: 0, missing: 0, invalid: 0, blocked: [], rows: [] };
    const result = readCodexTasks('/source', new AbortController().signal);
    child.emit('message', scan);
    child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(1_000);
    child.emit('close', 0);
    await expect(result).resolves.toEqual(scan);
    expect(child.kill).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
