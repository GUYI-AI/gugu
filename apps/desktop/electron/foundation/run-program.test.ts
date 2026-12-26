import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as desktopWorker from './desktop-worker';
import { MiseCommandError, runMiseProcess } from './mise-process';
import { endHeldThreads, killAllProgramsSync, runProgram } from './run-program';

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'run-program-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const node = (source: string, options: Parameters<typeof runProgram>[2] = {}) => runProgram(process.execPath, ['-e', source], options);
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
/** A program that starts another one, writes both pids to `file` and stays; neither ends when asked politely. */
const family = (file: string) => `
  const inner = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
  process.on('SIGTERM', () => {});
  inner.once('spawn', () => setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(file)}, process.pid + ' ' + inner.pid), 100));
  setInterval(() => {}, 1000);`;
const pidsIn = async (file: string) => {
  await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, 'utf8')).toMatch(/^\d+ \d+$/), { timeout: 20_000 });
  return readFileSync(file, 'utf8').split(' ').map(Number);
};

describe('a program run from a thread of its own', () => {
  it('gives back its output, its environment and its folder', async () => {
    const { stdout, stderr } = await node("console.log(process.env.WORD, process.cwd()); console.error('aside')", { cwd: dir, env: { ...process.env, WORD: 'given' } });
    expect(stdout.trim()).toBe(`given ${dir}`);
    expect(stderr.trim()).toBe('aside');
  });

  it("uses the app's environment as it is now when none is given", async () => {
    vi.stubEnv('RUN_PROGRAM_WORD', 'set later');
    try { expect((await node('console.log(process.env.RUN_PROGRAM_WORD)')).stdout.trim()).toBe('set later'); }
    finally { vi.unstubAllEnvs(); }
  });

  it('starts the program outside this thread', async () => {
    const started = vi.spyOn(desktopWorker, 'startDesktopWorker');
    await node('');
    expect(started).toHaveBeenCalledExactlyOnceWith('run-program', expect.anything());
    started.mockRestore();
  });

  it('says how a program failed: its exit code and output, a missing file, too long, too much', async () => {
    await expect(node("console.log('part'); console.error('why'); process.exit(3)")).rejects.toMatchObject({ message: 'why\n', code: 3, stdout: 'part\n', stderr: 'why\n' });
    await expect(runProgram(path.join(dir, 'absent'), [])).rejects.toMatchObject({ code: null, spawnErrorCode: 'ENOENT' });
    await expect(node('setInterval(() => {}, 1000)', { timeout: 300 })).rejects.toMatchObject({ timedOut: true, killed: true });
    await expect(node("process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000)", { maxBuffer: 1000 })).rejects.toThrow('stdout/stderr exceeded maxBuffer');
  });

  it('ends also while another process still holds the output: with the result, or when the time is up', async () => {
    const file = path.join(dir, 'holders');
    const started = performance.now();
    const leaves = (then: string, timeout = 20_000) => node(`
      const other = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
      require('node:fs').appendFileSync(${JSON.stringify(file)}, other.pid + ' ');
      other.unref(); console.log('2.1.358'); ${then}`, { timeout });
    try {
      await Promise.all([
        expect(leaves('')).resolves.toMatchObject({ stdout: '2.1.358\n' }),
        expect(leaves('process.exitCode = 3')).rejects.toMatchObject({ code: 3, stdout: '2.1.358\n' }),
        expect(leaves('setInterval(() => {}, 1000)', 2_000)).rejects.toMatchObject({ timedOut: true, stdout: '2.1.358\n' }),
      ]);
      expect(performance.now() - started).toBeLessThan(15_000);
    } finally { for (const pid of readFileSync(file, 'utf8').trim().split(' ')) process.kill(Number(pid), 'SIGKILL'); }
  });

  it('takes a program that simply ends as ended at once, without the quiet second', async () => {
    const started = performance.now();
    for (let i = 0; i < 5; i++) await node('');
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it.skipIf(process.platform === 'win32').each([0, 3])('stops what a program that ended with %i left running in its group', async (code) => {
    const file = path.join(dir, `left-${code}`);
    await node(`
      const left = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
      require('node:fs').writeFileSync(${JSON.stringify(file)}, String(left.pid)); left.unref(); process.exitCode = ${code};`, { timeout: 10_000 }).catch(() => {});
    const pid = Number(readFileSync(file, 'utf8'));
    await vi.waitFor(() => expect(gone(pid)).toBe(true), 2_000);
  });

  it('waits for output that is still coming after the program has ended', async () => {
    const { stdout } = await node(`
      const lines = "let n = 0; const t = setInterval(() => { console.log('late ' + ++n); if (n === 4) clearInterval(t); }, 400)";
      require('node:child_process').spawn(process.execPath, ['-e', lines], { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).unref();`);
    expect(stdout).toBe('late 1\nlate 2\nlate 3\nlate 4\n');
  });

  it('cancels with the reason given, once the whole tree has stopped', async () => {
    const file = path.join(dir, 'cancelled');
    const cancel = new AbortController();
    const run = node(family(file), { signal: cancel.signal });
    const settled = run.catch((error: unknown) => error);
    const pids = await pidsIn(file);
    const reason = new Error('no longer wanted');
    cancel.abort(reason);
    expect(await settled).toBe(reason);
    expect(pids.map(gone)).toEqual([true, true]);
    await expect(node('', { signal: cancel.signal })).rejects.toBe(reason);
  });

  it('ends every running program when the app goes away, those inside them too', async () => {
    const files = ['one', 'two'].map((name) => path.join(dir, name));
    const runs = files.map((file) => node(family(file)).catch((error: { signal?: string }) => error.signal));
    const pids = (await Promise.all(files.map(pidsIn))).flat();
    killAllProgramsSync();
    expect(await Promise.all(runs)).toEqual(['SIGKILL', 'SIGKILL']);
    await vi.waitFor(() => expect(pids.map(gone)).toEqual([true, true, true, true]));
  });

  it('ends a program that only came up after the app had begun to go away', async () => {
    const run = node('setInterval(() => {}, 1000)').catch((error: { signal?: string }) => error.signal);
    killAllProgramsSync();
    expect(await run).toBe('SIGKILL');
  });

  it('ends the others when one of them cannot be ended', async () => {
    const files = ['refused', 'other'].map((name) => path.join(dir, name));
    const runs = files.map((file) => node(family(file)).catch((error: { signal?: string }) => error.signal));
    await Promise.all(files.map(pidsIn));
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); });
    try { killAllProgramsSync(); } finally { kill.mockRestore(); }
    expect(await runs[1]).toBe('SIGKILL');
    killAllProgramsSync();
    expect(await runs[0]).toBe('SIGKILL');
  });

  it('keeps the exit code while a program is only just starting', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      const run = node('');
      endHeldThreads();
      expect(kill).not.toHaveBeenCalled();
      await run;
      await expect(runProgram(path.join(dir, 'missing'), [])).rejects.toThrow('ENOENT');
      endHeldThreads();
      expect(kill).not.toHaveBeenCalled();
    } finally { kill.mockRestore(); }
  });

  it('does not wait at exit for a program the system is still creating, and only then ends the process hard', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const held = Object.assign(new EventEmitter(), { postMessage: vi.fn() }) as unknown as Worker;
    const start = vi.spyOn(desktopWorker, 'startDesktopWorker').mockReturnValue(held);
    try {
      endHeldThreads();
      expect(kill).not.toHaveBeenCalled();
      const run = node('');
      endHeldThreads();
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGKILL');
      const { shared } = start.mock.calls[0]![1]!.workerData as { shared: SharedArrayBuffer };
      Atomics.store(new Int32Array(shared), 0, 4321);
      endHeldThreads();
      expect(kill).toHaveBeenCalledOnce();
      held.emit('message', { result: { stdout: '', stderr: '' } });
      await run;
    } finally { kill.mockRestore(); start.mockRestore(); }
  });
});

describe('a mise command', () => {
  const mise = (source: string, extra: { signal?: AbortSignal; onOutput?: (line: string) => void } = {}) =>
    runMiseProcess(process.execPath, ['-e', source], { cwd: dir, env: process.env, ...extra });

  it('reports its progress line by line, across broken chunks and without a last line end', async () => {
    const lines: string[] = [];
    const out = await mise(`const w = t => process.stderr.write(t); w('first\\nsec'); setTimeout(() => { w('ond\\r\\nlast'); console.log(' done ') }, 100)`, { onOutput: (line) => lines.push(line) });
    expect(lines).toEqual(['first', 'second', 'last']);
    expect(out).toBe('done');
  });

  it("fails with mise's own cause, and as it is when mise never ran", async () => {
    const failed = mise("console.error('mise ERROR broken\\nmise ERROR Version: 1\\nmise ERROR Run with --verbose'); process.exit(1)");
    await expect(failed).rejects.toBeInstanceOf(MiseCommandError);
    await expect(failed).rejects.toThrow(/^broken$/);
    await expect(mise('process.exit(7)')).rejects.toThrow('mise exited with code 7');
    const missing = runMiseProcess(path.join(dir, 'absent'), [], { cwd: dir, env: process.env });
    await expect(missing).rejects.not.toBeInstanceOf(MiseCommandError);
    await expect(missing).rejects.toMatchObject({ spawnErrorCode: 'ENOENT' });
  });
});
