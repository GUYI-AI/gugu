import { SHARE_ENV } from 'node:worker_threads';
import { killTreeNow, type ExecResult, type ProcessGroupExecOptions } from '@gugu/session-core/exec';
import { startDesktopWorker } from './desktop-worker';

type ProgramOptions = Omit<ProcessGroupExecOptions, 'onSpawn'>;
export type ProgramJob = {
  command: string;
  args: string[];
  options: Omit<ProgramOptions, 'signal' | 'onStderr'>;
  streamStderr: boolean;
  /** Two Int32: the program's pid (0 until it is there, -1 once it has ended), and whether the app is quitting. */
  shared: SharedArrayBuffer;
};
export type ProgramReply =
  | { stderr: string }
  | { result: ExecResult }
  | { failure: { message: string; fields: Record<string, unknown> } };

const running = new Set<Int32Array>();
let watchingExit = false;

/**
 * Run a program to its end and collect its output: `execInProcessGroup`, started from a thread of its own.
 *
 * @@@start-off-main - Creating a process holds the calling thread until the system has created it. Windows examines a
 * program file it has not run before inside that call: 7-28 s for mise.exe and claude.exe on a clean Windows 11, once per
 * new file, so again after every update. On the main thread that is a frozen app; reading the file beforehand does not
 * shorten it. One thread per program, so one that is held never delays another. Same path on every system.
 */
export async function runProgram(command: string, args: string[], { signal, onStderr, ...options }: ProgramOptions = {}): Promise<ExecResult> {
  signal?.throwIfAborted();
  const shared = new SharedArrayBuffer(8);
  const program = new Int32Array(shared);
  const job: ProgramJob = { command, args, options, streamStderr: onStderr !== undefined, shared };
  // The app's own environment, not a copy: a copy's names are case-sensitive on Windows. Its start-up preloads stay out.
  const worker = startDesktopWorker('run-program', { workerData: job, env: SHARE_ENV, execArgv: [] });
  running.add(program);
  if (!watchingExit) process.once('exit', endHeldThreads);
  watchingExit = true;
  const abort = () => worker.postMessage('abort');
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise<ExecResult>((resolve, reject) => {
      worker.on('message', (message: ProgramReply) => {
        if ('stderr' in message) onStderr?.(message.stderr);
        else if ('result' in message) resolve(message.result);
        else reject(Object.assign(new Error(message.failure.message), message.failure.fields));
      });
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`The thread running ${command} ended without a result (${code})`)));
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    running.delete(program);
    signal?.removeEventListener('abort', abort);
  }
}

/** The app is going away: end every program started here. One still being created is ended by its own thread. */
export function killAllProgramsSync(): void {
  for (const program of running) {
    Atomics.store(program, 1, 1);
    const pid = Atomics.load(program, 0);
    if (pid > 0) killTreeNow(pid);
  }
}

/**
 * For the moment this process exits (its `exit` event calls it; `process.reallyExit` has none, so its caller does).
 *
 * @@@held-thread-at-exit - Exiting waits for every thread, also for one the system holds while it creates a program: the
 * app would stay on, closed, for as long. Everything is saved and stopped by now, so the process ends without waiting.
 * A program that is only just starting is there within milliseconds: the exit then keeps its code, which says whether a
 * server is to be started again.
 */
export function endHeldThreads(): void {
  const until = Date.now() + 500;
  for (const program of running) {
    if (Atomics.wait(program, 0, 0, Math.max(0, until - Date.now())) === 'timed-out') process.kill(process.pid, 'SIGKILL');
  }
}
