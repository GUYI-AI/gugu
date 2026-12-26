import { basename, dirname, isAbsolute, sep } from 'node:path';

/** A native record location is authority for one thread, never for another thread's file. */
export function codexRolloutPath(threadId: string, value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || !threadId
    || !basename(value).startsWith('rollout-')
    || !rolloutNamesThread(basename(value), threadId)) {
    throw new Error(`Codex record location is unavailable or does not match thread ${threadId}`);
  }
  return value;
}

/**
 * @@@one-file-one-path - a record path as Codex reports it, under one spelling. On Windows it names the rollout it
 * resumes in the verbatim form (`\\?\C:\…`, `\\?\UNC\server\…`) and a new one plainly; read as two files, one record was
 * folded twice. Called where Codex reports a path, not where a stored one is read: that would read its record again.
 */
export function plainRecordPath(path: string): string {
  return path.replace(/^\\\\\?\\(?:(UNC\\)|(?=[a-z]:\\))/i, (_, unc?: string) => unc ? '\\\\' : '');
}

/** Native continuations name both the thread and its segment; retain the record reader's existing forms. */
function rolloutNamesThread(name: string, threadId: string): boolean {
  if (!name.endsWith('.jsonl')) return false;
  const stem = name.slice(0, -'.jsonl'.length);
  return stem.endsWith(`-${threadId}`) || stem.endsWith(`_${threadId}`) || stem.includes(`-${threadId}_`);
}

/** The reported file's native store also holds its history_base and child records. */
export function codexRolloutRoot(path: string): string {
  const marker = `${sep}sessions${sep}`;
  const at = path.lastIndexOf(marker);
  return at < 0 ? dirname(path) : path.slice(0, at + marker.length - 1);
}
