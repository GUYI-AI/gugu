import type { CodexTaskSelection, HistoryVerification, ManagedHistoryCheck } from './codex-task-source';
import { fork } from '@gugu/core/local/childProcess';
import type { CodexTaskScan, CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';
import { desktopWorkerPath } from '../../worker-manifest';
import { log } from '@main/lib/logger';
import { importError } from '@shared/core/session-import/import-error-code';

function validScan(value: unknown): value is CodexTaskScan {
  if (!value || typeof value !== 'object') return false;
  const scan = value as CodexTaskScan;
  return ['ready', 'unavailable'].includes(scan.status) && [scan.indexed, scan.missing, scan.invalid].every(Number.isSafeInteger)
    && Array.isArray(scan.blocked) && Array.isArray(scan.rows) && scan.rows.every(row => row && typeof row.id === 'string' && typeof row.title === 'string'
      && typeof row.cwd === 'string' && typeof row.relativePath === 'string' && typeof row.revision === 'string'
      && Number.isFinite(row.updatedAt) && Number.isSafeInteger(row.sizeBytes) && Array.isArray(row.files)
      && row.files.every(file => typeof file.relativePath === 'string' && typeof file.nativeId === 'string' && typeof file.cwd === 'string'));
}

export function readCodexTasks(sourceRoot: string, signal: AbortSignal, selection?: CodexTaskSelection): Promise<CodexTaskScan> {
  return run({ sourceRoot, selection }, signal, validScan);
}

export function verifyCodexTaskFiles(sourceRoot: string, rows: CodexTaskSourceRow[], signal: AbortSignal, check?: ManagedHistoryCheck) {
  return run({ sourceRoot, verify: rows, check }, signal, (value): value is HistoryVerification => {
    const reply = value as HistoryVerification;
    return !!reply && Array.isArray(reply.conflicts) && !!reply.selected && rows.every(row =>
      reply.conflicts.includes(row.id) || reply.selected[row.id]?.length === row.files.length);
  });
}

export type CodexTaskRequest = { sourceRoot: string; selection?: CodexTaskSelection; verify?: CodexTaskSourceRow[]; check?: ManagedHistoryCheck };

const WORKER_TIMEOUT_MS = 30_000;

function run<T>(request: CodexTaskRequest, signal: AbortSignal, validate: (value: unknown) => value is T): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = fork(desktopWorkerPath('codex-task-scan'), [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced',
    });
    let reply: unknown;
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      return true;
    };
    const fail = (error: unknown, exitCode?: number | null, timeoutMs?: number) => {
      if (!finish()) return;
      if (exitCode === undefined) child.kill('SIGKILL');
      if (signal.aborted) { reject(signal.reason); return; }
      log.warn('[codex-task-import] Source worker failed', { sourceRoot: request.sourceRoot, error, exitCode, timeoutMs });
      reject(importError('codex-import-source-unreadable'));
    };
    const abort = () => fail(signal.reason);
    // A wedged worker may never emit close, including after a reply or cancellation.
    const timer = setTimeout(() => fail(new Error('Codex import worker timed out'), undefined, WORKER_TIMEOUT_MS), WORKER_TIMEOUT_MS);
    child.stderr?.resume();
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', error => fail(error));
    child.on('message', message => { reply = message; });
    child.once('close', code => {
      if (settled) return;
      if (code !== 0 || !validate(reply)) fail(new Error('Incomplete Codex worker response'), code);
      else if (finish()) resolve(reply);
    });
    try { child.send(request, error => { if (error) fail(error); }); }
    catch (error) { fail(error); }
    if (signal.aborted) abort();
  });
}
