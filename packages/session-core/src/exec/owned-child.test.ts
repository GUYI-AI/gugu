import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { spawnOwnedChild, taskkillFailure } from './owned-child';

it.skipIf(process.platform === 'win32')('reuses the stop promise and waits for the owned process to exit', async () => {
  const owned = spawnOwnedChild(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], {
    stdio: 'ignore', onError: () => {},
  });
  try {
    await once(owned.child, 'spawn');
    const stopped = owned.stop();
    expect(owned.stop()).toBe(stopped);
    await stopped;
    expect(owned.child.signalCode).toBe('SIGTERM');
  } finally { await owned.stop(); }
});

it('settles repeated stops when the executable could not be spawned', async () => {
  const onError = vi.fn();
  const owned = spawnOwnedChild(`${process.execPath}.missing-owned-child-fixture`, [], { onError, stdio: 'ignore' });
  const failed = once(owned.child, 'error');
  const stopped = owned.stop();
  owned.kill();
  expect(owned.stop()).toBe(stopped);
  await expect(failed).resolves.toEqual([expect.objectContaining({ code: 'ENOENT' })]);
  await expect(stopped).resolves.toBeUndefined();
  expect(onError).toHaveBeenCalledTimes(1);
});

// gugu-dev#1838: a failed tree kill on Windows read only "Command failed: …taskkill.exe /PID 1416 /T /F", the same text
// for a refusal and for our own 5 s timeout. The reason has to say which one it was and what taskkill printed.
describe('taskkillFailure', () => {
  it('names our timeout when it killed taskkill', () => {
    expect(taskkillFailure({ killed: true, signal: 'SIGTERM', code: null }, '', ''))
      .toBe('timed out and was killed (SIGTERM); printed nothing');
  });

  it('keeps taskkill exit code and its own words when it refused', () => {
    expect(taskkillFailure({ killed: false, code: 1 }, '', 'ERROR: The process with PID 1416 could not be terminated.\r\nReason: Access is denied.\r\n'))
      .toBe('exit 1; ERROR: The process with PID 1416 could not be terminated.\r\nReason: Access is denied.');
  });

  it('reads the exit status of the synchronous form', () => {
    expect(taskkillFailure({ status: 255 }, Buffer.from('SUCCESS: The process with PID 4960 has been terminated.\r\n'), Buffer.from('')))
      .toBe('exit 255; SUCCESS: The process with PID 4960 has been terminated.');
  });
});
