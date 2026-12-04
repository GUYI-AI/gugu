import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { noopLogger } from '@gugu/session-shared/logger';
import { NodePtyProcess } from './node-pty-spawner';

it('fails the owning Windows PTY when its input pipe reports an asynchronous write error', async () => {
  const input = new EventEmitter();
  const exits: Array<(exit: { exitCode: number }) => void> = [];
  const native = {
    pid: 123,
    _agent: { inSocket: input },
    write: vi.fn(), resize: vi.fn(), onData: vi.fn(),
    onExit: (cb: (exit: { exitCode: number }) => void) => { exits.push(cb); },
    kill: vi.fn(() => { for (const cb of exits) cb({ exitCode: 0 }); }),
  };
  const logger = { ...noopLogger, error: vi.fn() };
  const terminal = new NodePtyProcess(native, { markExited: vi.fn(), kill: vi.fn() }, logger, 'win32');
  const exited = vi.fn();
  terminal.onExit(exited);
  const error = Object.assign(new Error('write EAGAIN'), { code: 'EAGAIN' });
  terminal.write('healthy terminal reply');
  expect(native.write).toHaveBeenCalledWith('healthy terminal reply');
  native.write.mockClear();

  // Writable emits this after write() has returned, outside the caller's try/catch.
  await expect(Promise.resolve().then(() => input.emit('error', error))).resolves.toBe(true);
  expect(logger.error).toHaveBeenCalledWith('NodePtyProcess: input pipe failed', {
    pid: 123, code: 'EAGAIN', error: 'write EAGAIN',
  });
  expect(native.kill).toHaveBeenCalledTimes(1);
  expect(exited).toHaveBeenCalledWith({ exitCode: 1, signal: undefined });
  expect(() => terminal.write('late terminal reply')).not.toThrow();
  expect(native.write).not.toHaveBeenCalled();
  // A deferred error may still arrive after the native exit callback.
  expect(() => input.emit('error', error)).not.toThrow();
  expect(native.kill).toHaveBeenCalledTimes(1);
});
