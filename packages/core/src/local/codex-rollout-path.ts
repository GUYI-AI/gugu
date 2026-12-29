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

/**
 * @@@extended-length-paths - On Windows Codex spells paths in its index, and sometimes in its records, in the
 * extended-length form (`\\?\C:\…`, `\\?\UNC\server\…`). It names the same file; compare and resolve the plain spelling.
 *
 * @@@one-file-one-path - Codex names a rollout it resumes in that form and a new one plainly; read as two files, one record
 * was folded twice. Plain it where Codex reports the path, not where a stored one is read: that would read its record again.
 * A volume with no drive letter (`\\?\Volume{…}\`) has no plain form: kept as named.
 */
export const plainCodexPath = <T>(path: T) => typeof path === 'string'
  ? path.replace(/^\\\\\?\\(?!Volume\{)(UNC\\)?/, (_, unc) => unc ? '\\\\' : '') as T : path;
