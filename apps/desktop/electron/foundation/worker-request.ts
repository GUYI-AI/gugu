import { fork } from '@gugu/core/local/childProcess';

type WorkerOptions<T> = {
  decode: (value: unknown) => T;
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  serialization?: 'json' | 'advanced';
  stderr?: (chunk: string) => void;
  closed?: (code: number | null, signal: NodeJS.Signals | null) => Error;
};

export class WorkerTimeout extends Error {
  constructor(readonly timeoutMs: number) { super(`no answer within ${timeoutMs} ms`); }
}

const EXIT_GRACE_MS = 1_000;

// IPC delivers one complete result. Reclaim a stuck child independently of the request.
function reapAfterReply(child: ReturnType<typeof fork>) {
  if (child.exitCode != null || child.signalCode != null) return;
  function stop() {
    clear();
    child.kill('SIGKILL');
  }
  function clear() {
    clearTimeout(timer);
    process.off('exit', stop);
  }
  const timer = setTimeout(stop, EXIT_GRACE_MS);
  timer.unref();
  process.once('exit', stop);
  child.once('exit', clear);
  child.once('close', clear);
}

/** One request per fork. A close without a reply is a failure. A late close cannot revoke a reply. */
export function runWorkerRequest<T>(entry: string, request: object, options: WorkerOptions<T>): Promise<T> {
  const { signal, timeoutMs, stderr } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = fork(entry, [], {
      env: { ...(options.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: options.serialization ?? 'advanced',
    });
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const fail = (error: unknown, closed = false) => {
      if (settled) return;
      finish();
      if (!closed) child.kill('SIGKILL');
      reject(error);
    };
    const abort = () => fail(signal?.reason);
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => fail(new WorkerTimeout(timeoutMs)), timeoutMs);
    child.stderr?.on('error', error => fail(error));
    if (stderr) child.stderr?.setEncoding('utf8').on('data', stderr);
    else child.stderr?.resume();
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', error => fail(error));
    child.once('message', reply => {
      if (settled) return;
      let value: T;
      try { value = options.decode(reply); }
      catch (error) { fail(error); return; }
      finish();
      resolve(value);
      reapAfterReply(child);
    });
    child.once('close', (code, exitSignal) => {
      if (!settled) fail(options.closed?.(code, exitSignal) ?? new Error(`Worker closed without a response (${exitSignal ?? code})`), true);
    });
    try { child.send(request, error => { if (error) fail(error); }); }
    catch (error) { fail(error); }
    if (signal?.aborted) abort();
  });
}
