import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FoldCheckpoint } from '@gugu/session-core/session-record';
import { lockLocalFile } from '../../lib/proper-lockfile';

/**
 * The fold worker checks the live reader's file identity while taking its checkpoint. Keep that check and
 * publication together so a pending save cannot put an old offset back after the journal writer invalidated it.
 */
export async function withCheckpointWrite(file: string | null, write: () => Promise<void>): Promise<void> {
  if (!file) return write();
  await mkdir(dirname(file), { recursive: true });
  let lost: Error | undefined;
  const release = await lockLocalFile(file, 'checkpoint', error => { lost = error; });
  try {
    await write();
    if (lost) throw lost;
  } finally { await release(); }
}

export async function publishCheckpoint(file: string, point: FoldCheckpoint | null): Promise<void> {
  const tmp = `${file}.${process.pid}.fold.tmp`;
  await writeFile(tmp, JSON.stringify(point), 'utf8');
  await rename(tmp, file);
}
