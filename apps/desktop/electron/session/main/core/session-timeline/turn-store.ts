import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
      return JSON.parse(await readFile(join(dir, generation, `${segment}.json`), 'utf8')) as TimelineSegment;
    },
  };
}

/** Removes every generation but `keep`: only the checkpoint's generation is read again. */
export async function keepTurnGeneration(dir: string, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => name !== keep).map((name) => rm(join(dir, name), { recursive: true, force: true })));
}
