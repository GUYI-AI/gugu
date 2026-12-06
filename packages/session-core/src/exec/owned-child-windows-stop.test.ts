import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

// gd#2348: on Windows the tree stop is `taskkill /T /F` on the live root. When the first taskkill failed and the root
// lived on, every later stop of that handle reused the first failure and never ran taskkill again: the adapter stayed
// alive for hours and each start of its session waited for an exit that could not come. These tests run the Windows
// path with a real root process and a scripted taskkill, so each way a first taskkill fails is its own case.
type Taskkill = (pid: number) => { error: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null; stdout: string; stderr: string };
const h = vi.hoisted(() => ({ taskkill: [] as Taskkill[], calls: [] as number[] }));

// Only the scripted first failures are fake. Every other taskkill is the real one on Windows; elsewhere it ends the
// root the way taskkill would.
vi.mock('../../../core/src/local/childProcess.ts', async (original) => {
  const real = await original<typeof import('../../../core/src/local/childProcess.ts')>();
  return {
    ...real,
    execFile: (file: string, args: string[], options: object, callback: (error: unknown, stdout: string, stderr: string) => void) => {
      const pid = Number(args[args.indexOf('/PID') + 1]);
      h.calls.push(pid);
      const scripted = h.taskkill.shift();
      if (!scripted && process.platform === 'win32') return real.execFile(file, args, options, callback);
      const outcome = (scripted ?? killRoot)(pid);
      setImmediate(() => callback(outcome.error, outcome.stdout, outcome.stderr));
    },
  };
});

import { spawnOwnedChild } from './owned-child';

/** What a working taskkill does: the root ends. */
const killRoot: Taskkill = (pid) => {
  process.kill(pid, 'SIGKILL');
  return { error: null, stdout: `SUCCESS: The process with PID ${pid} (child process of PID 1) has been terminated.`, stderr: '' };
};
const timedOut: Taskkill = () => ({ error: Object.assign(new Error('Command failed: taskkill'), { killed: true, signal: 'SIGTERM', code: null }), stdout: '', stderr: '' });
const accessDenied: Taskkill = (pid) => ({
  error: Object.assign(new Error('Command failed: taskkill'), { code: 1 }), stdout: '',
  stderr: `ERROR: The process with PID ${pid} could not be terminated.\r\nReason: Access is denied.\r\n`,
});
/** /T ended the children and reported success, but the root itself is still running. */
const childrenOnly: Taskkill = () => ({ error: null, stdout: 'SUCCESS: The process with PID 4242 (child process of PID 1) has been terminated.', stderr: '' });

const FIRST_FAILURES: [string, Taskkill, RegExp][] = [
  ['taskkill timed out', timedOut, /timed out and was killed/],
  ['taskkill was refused', accessDenied, /Access is denied/],
  ['taskkill ended only the children', childrenOnly, /still running .*after taskkill/],
];

type Root = { owned: ReturnType<typeof spawnOwnedChild>; onError: ReturnType<typeof vi.fn>; exited: Promise<unknown[]> };
const roots: Root[] = [];
function spawnRoot(): Root {
  const onError = vi.fn();
  const owned = spawnOwnedChild(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], { stdio: 'ignore', onError, platform: 'win32' });
  const root = { owned, onError, exited: once(owned.child, 'exit') };
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const { owned } of roots.splice(0)) if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill();
  h.taskkill = [];
  h.calls = [];
});

const STOP = { graceMs: 200, killMs: 200 };

describe.each(FIRST_FAILURES)('the first taskkill failed (%s) and the root lived on', (_name, firstFailure, reason) => {
  it('a later kill runs taskkill again and the root ends', async () => {
    const root = spawnRoot();
    await once(root.owned.child, 'spawn');
    h.taskkill = [firstFailure];
    root.owned.kill();
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    // Give the first attempt time to settle as failed while the root is still alive.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(root.owned.child.exitCode ?? root.owned.child.signalCode).toBeNull();

    root.owned.kill();
    await vi.waitFor(() => expect(h.calls).toEqual([root.owned.child.pid, root.owned.child.pid]), { timeout: 2_000 });
    await root.exited;
  });

  it('stop reports that taskkill failure, and a later stop tries again', async () => {
    const root = spawnRoot();
    await once(root.owned.child, 'spawn');
    h.taskkill = [firstFailure];
    await expect(root.owned.stop(STOP)).rejects.toThrow(reason);

    await expect(root.owned.stop(STOP)).resolves.toBeUndefined();
    expect(h.calls).toHaveLength(2);
    await root.exited;
  });
});

it('a stop already running is shared, not doubled', async () => {
  const root = spawnRoot();
  await once(root.owned.child, 'spawn');
  root.owned.kill();
  const stopped = root.owned.stop(STOP);
  expect(root.owned.stop(STOP)).toBe(stopped);
  await stopped;
  expect(h.calls).toHaveLength(1);
});
