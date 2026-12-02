import { basename, dirname, isAbsolute, sep } from 'node:path';

export class CodexRecordLocationUnavailableError extends Error {
  constructor(threadId: string) {
    super(`Codex has not reported a readable record location for thread ${threadId}; resume the session to locate its record`);
    this.name = 'CodexRecordLocationUnavailableError';
  }
}

/** A native record location is authority for one thread, never for another thread's file. */
export function codexRolloutPath(threadId: string, value: unknown): string {
  if (value === '' || value === undefined || value === null) throw new CodexRecordLocationUnavailableError(threadId);
  if (typeof value !== 'string' || !isAbsolute(value) || !threadId
    || !basename(value).startsWith('rollout-')
    || !basename(value).endsWith(`-${threadId}.jsonl`)) {
    throw new Error(`Codex record location is unavailable or does not match thread ${threadId}`);
  }
  return value;
}

/** The reported file's native store also holds its history_base and child records. */
export function codexRolloutRoot(path: string): string {
  const marker = `${sep}sessions${sep}`;
  const at = path.lastIndexOf(marker);
  return at < 0 ? dirname(path) : path.slice(0, at + marker.length - 1);
}
