import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FoldCheckpoint } from '@gugu/session-core/session-record';
import { lockLocalFile } from '../../lib/proper-lockfile';

/**
 * A checkpoint has two writers: the fold process saves it (`publishCheckpoint`), and the main process clears it to null
 * when it replaces a journal (`replaceJournal` in `sessions/session-journal.ts`), under the same lock. A journal source
 * resuming from a checkpoint relies on that clearing (`jsonl-tail-source.ts`: "The journal writer invalidates the
 * checkpoint on rewrite"), so a change to where a checkpoint lives or what it holds changes `replaceJournal` too.
 */

/**
 * The fold worker checks the live reader's file identity while taking its checkpoint. Keep that check and
 * publication together so a pending save cannot put an old offset back after the journal writer invalidated it.
 */
export async function withCheckpointWrite<T>(file: string | null, write: () => Promise<T>): Promise<T> {
  if (!file) return write();
  await mkdir(dirname(file), { recursive: true });
  let lost: Error | undefined;
  const release = await lockLocalFile(file, 'checkpoint', error => { lost = error; });
  try {
    const result = await write();
    if (lost) throw lost;
    return result;
  } finally { await release(); }
}

export async function publishCheckpoint(file: string, point: FoldCheckpoint | null): Promise<void> {
  const tmp = `${file}.${process.pid}.fold.tmp`;
  await writeFile(tmp, JSON.stringify(point), 'utf8');
  await rename(tmp, file);
}
