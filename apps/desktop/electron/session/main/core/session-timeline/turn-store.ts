import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TimelineSegment, TimelineTurnStore } from '@gugu/session-core/session-record';

/**
 * A session's stored turns (`TimelineTurnStore`), beside its checkpoint: `<dir>/<generation>/<segment>.json`. The fold
 * thread and the session's timeline both write here; a segment is written whole by rename, and both write the same
 * turns under the same name, so either may read it at any time.
 */
export function createTurnStore(dir: string): TimelineTurnStore {
  return {
    async write(generation, segment, data) {
      const target = join(dir, generation, `${segment}.json`);
      await mkdir(join(dir, generation), { recursive: true });
      // Beside the target, so the rename is atomic; per thread, as two threads may write the same segment.
      const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(tmp, JSON.stringify(data), 'utf8');
      await rename(tmp, target);
    },
    async read(generation, segment) {
      // One positional read of the size it has: a segment is written whole by rename, never appended.
      const handle = await open(join(dir, generation, `${segment}.json`), 'r');
      try {
        const { size } = await handle.stat();
        const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(size), 0, size, 0);
        if (bytesRead !== size) throw new Error(`turn segment read ${bytesRead} of ${size} bytes`);
        return JSON.parse(buffer.toString('utf8')) as TimelineSegment;
      } finally {
        await handle.close();
      }
    },
  };
}

/** Removes every generation but `keep`: only the checkpoint's generation is read again. */
export async function keepTurnGeneration(dir: string, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => name !== keep).map((name) => rm(join(dir, name), { recursive: true, force: true })));
}
