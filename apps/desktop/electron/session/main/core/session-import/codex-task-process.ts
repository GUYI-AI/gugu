import type { CodexTaskSelection, HistoryVerification, ManagedHistoryCheck } from './codex-task-source';
import { runWorkerRequest, WorkerTimeout } from '../../../../foundation/worker-request';
import type { CodexTaskScan, CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';
import { desktopWorkerPath } from '../../worker-manifest';
import { log } from '@main/lib/logger';
import { importError } from '@shared/core/session-import/import-error-code';

function validScan(value: unknown): value is CodexTaskScan {
  if (!value || typeof value !== 'object') return false;
  const scan = value as CodexTaskScan;
  return ['ready', 'unavailable'].includes(scan.status) && [scan.indexed, scan.missing, scan.invalid, scan.pending].every(Number.isSafeInteger)
    && Array.isArray(scan.blocked) && Array.isArray(scan.rows) && scan.rows.every(row => row && typeof row.id === 'string' && typeof row.title === 'string'
      && typeof row.cwd === 'string' && typeof row.relativePath === 'string' && typeof row.revision === 'string'
      && Number.isFinite(row.updatedAt) && Number.isSafeInteger(row.sizeBytes) && Array.isArray(row.files)
      && row.files.every(file => file && typeof file.relativePath === 'string' && typeof file.nativeId === 'string' && typeof file.cwd === 'string'));
}

export function readCodexTasks(sourceRoot: string, signal: AbortSignal, selection?: CodexTaskSelection): Promise<CodexTaskScan> {
  return run({ sourceRoot, selection }, signal, validScan);
}

export function verifyCodexTaskFiles(sourceRoot: string, rows: CodexTaskSourceRow[], signal: AbortSignal, check?: ManagedHistoryCheck) {
  return run({ sourceRoot, verify: rows, check }, signal, (value): value is HistoryVerification => {
    const reply = value as HistoryVerification;
    if (!reply || !Array.isArray(reply.conflicts) || !reply.selected || typeof reply.selected !== 'object') return false;
    const ids = new Set(rows.map(row => row.id));
    if (Object.keys(reply.selected).some(id => !ids.has(id)) || reply.conflicts.some(id => !ids.has(id))) return false;
    return rows.every(row => {
      const files = reply.selected[row.id];
      if (reply.conflicts.includes(row.id)) return files === undefined;
      return Array.isArray(files) && files.length === row.files.length && row.files.every((expected, i) => {
        const file = files[i];
        if (!file || typeof file.relativePath !== 'string') return false;
        if (check?.scope === 'plan' && file.stamp === undefined) return true;
        return typeof file.stamp === 'string' && file.source === expected.stamp;
      });
    });
  });
}

export type CodexTaskRequest = { sourceRoot: string; selection?: CodexTaskSelection; verify?: CodexTaskSourceRow[]; check?: ManagedHistoryCheck };

const WORKER_TIMEOUT_MS = 30_000;

async function run<T>(request: CodexTaskRequest, signal: AbortSignal, validate: (value: unknown) => value is T): Promise<T> {
  try {
    return await runWorkerRequest(desktopWorkerPath('codex-task-scan'), request, {
      signal, timeoutMs: WORKER_TIMEOUT_MS,
      decode(reply) {
        if (!validate(reply)) throw new Error('Incomplete Codex worker response');
        return reply;
      },
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    log.warn('[codex-task-import] Source worker failed', {
      sourceRoot: request.sourceRoot, error, timeoutMs: error instanceof WorkerTimeout ? error.timeoutMs : undefined,
    });
    throw importError('codex-import-source-unreadable');
  }
}
