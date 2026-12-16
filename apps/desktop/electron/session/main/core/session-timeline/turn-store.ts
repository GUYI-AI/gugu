import { mkdir, open, readdir, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { SegmentParts, type TimelineSegment, type TimelineTurnStore } from '@gugu/session-core/session-record';

/** How much of a segment file is read at a time: a line longer than this is gathered across reads. */
const READ_CHUNK = 1 << 20;
/** How many characters of lines a segment append gathers before it writes them. */
const WRITE_BATCH_CHARS = 4 << 20;

/**
 * A session's stored turns (`TimelineTurnStore`), beside its checkpoint: `<dir>/<generation>/<segment>.jsonl`, one turn
 * or one item's pictures a line. Only the fold process writes here; a reader (the index worker) may read at any time.
 * @@@segment-lines - a line is there once its newline is: a reader leaves out a last line without one (still being
 * written, or cut by a crash), and the next append removes such a line before it adds its own. Nothing past the
 * checkpoint's count is read, so a line lost that way is folded again.
 */
export function createTurnStore(dir: string): TimelineTurnStore {
  return {
    async append(generation, segment, data) {
      await mkdir(join(dir, generation), { recursive: true });
      const handle = await open(join(dir, generation, `${segment}.jsonl`), 'a+');
      try {
        await cutUnfinishedLine(handle);
        // @@@segment-write - lines go to disk a few MB at a write, not one write per turn: a fold reads turns faster than
        // one write each takes, and the turns waiting for their segment's write are held until it is done (12-17: a 1 GB
        // record held ~6,500 turns, 400 MB, at the end of its first read).
        let batch: string[] = [];
        let size = 0;
        const flush = async () => { if (batch.length > 0) await handle.write(batch.join('')); batch = []; size = 0; };
        const add = async (line: string) => {
          // A line as long as a batch goes alone: joined to others it would be copied once more.
          if (line.length >= WRITE_BATCH_CHARS) { await flush(); await handle.write(line); return; }
          batch.push(line);
          size += line.length;
          if (size >= WRITE_BATCH_CHARS) await flush();
        };
        for (const turn of data.turns) await add(`${JSON.stringify({ turn })}\n`);
        for (const image of data.images) await add(`${JSON.stringify({ image })}\n`);
        await flush();
      } finally {
        await handle.close();
      }
    },
    async read(generation, segment) {
      const handle = await open(join(dir, generation, `${segment}.jsonl`), 'r');
      try {
        const parts = new SegmentParts();
        for await (const line of finishedLines(handle)) {
          const one = JSON.parse(line) as { turn?: TimelineSegment['turns'][number]; image?: TimelineSegment['images'][number] };
          parts.add({ turns: one.turn ? [one.turn] : [], images: one.image ? [one.image] : [] });
        }
        return parts.segment;
      } finally {
        await handle.close();
      }
    },
  };
}

/** The file's lines that end in a newline, one at a time. */
async function* finishedLines(handle: FileHandle): AsyncGenerator<string> {
  let pending: Buffer[] = [];
  let position = 0;
  for (;;) {
    const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(READ_CHUNK), 0, READ_CHUNK, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    const chunk = buffer.subarray(0, bytesRead);
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, end));
      yield Buffer.concat(pending).toString('utf8');
      pending = [];
      start = end + 1;
    }
    if (start < chunk.length) pending.push(Buffer.from(chunk.subarray(start)));
  }
}

/** A last line without its newline is removed: the append that wrote it did not finish. */
async function cutUnfinishedLine(handle: FileHandle): Promise<void> {
  const { size } = await handle.stat();
  let end = size;
  while (end > 0) {
    const from = Math.max(0, end - READ_CHUNK);
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(end - from), 0, end - from, from);
    const newline = buffer.subarray(0, bytesRead).lastIndexOf(10);
    if (newline !== -1) { end = from + newline + 1; break; }
    end = from;
  }
  if (end !== size) await handle.truncate(end);
}

/** Removes every generation but `keep`: only the checkpoint's generation is read again. */
export async function keepTurnGeneration(dir: string, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => name !== keep).map((name) => rm(join(dir, name), { recursive: true, force: true })));
}
