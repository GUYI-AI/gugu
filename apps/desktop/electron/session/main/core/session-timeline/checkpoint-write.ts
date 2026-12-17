import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FoldCheckpoint } from '@gugu/session-core/session-record';
import { keyedSerialQueue } from '../sessions/keyed-serial-queue';

const writes = keyedSerialQueue();

/**
 * The fold is the only writer of checkpoints (@@@checkpoint-writer): its saves of one checkpoint run one at a
 * time, so a pending save cannot put an older point back over a newer one. Nothing outside it takes part: a journal
 * rewritten under a saved point fails that point's mark, and the fold then reads the journal whole.
 */
export async function withCheckpointWrite(file: string | null, write: () => Promise<void>): Promise<void> {
  if (!file) return write();
  return writes(file, async () => {
    await mkdir(dirname(file), { recursive: true });
    await write();
  });
}

export async function publishCheckpoint(file: string, point: FoldCheckpoint): Promise<void> {
  const tmp = `${file}.${process.pid}.fold.tmp`;
  await writeFile(tmp, JSON.stringify(point), 'utf8');
  await rename(tmp, file);
}
