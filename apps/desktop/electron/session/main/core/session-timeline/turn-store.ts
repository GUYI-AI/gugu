import { mkdir, open, readdir, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { TIMELINE_SEGMENT_TURNS, turnFacts, type StoredTurn, type TimelineSegment, type TimelineTurnStore } from '@gugu/session-core/session-record';
import { DirectoryRenewed, TurnDirectory, type TurnLine, type TurnSpan } from './turn-directory';

/** How much of a segment file is read at a time: a line longer than this is gathered across reads. */
const READ_CHUNK = 1 << 20;
/** How many characters of lines a segment append gathers before it writes them. */
const WRITE_BATCH_CHARS = 4 << 20;

/** How often one read starts over because the directory was: once for each time it was removed or damaged meanwhile. */
const RENEWALS = 3;

type StoredLine = Partial<StoredTurn> & { image?: TimelineSegment['images'][number] };
export type TurnStore = TimelineTurnStore & {
  /** The directory covers every segment of the generation's first `count` turns: what the index reads (`TurnDirectory.since`). */
  cover(generation: string, count: number): Promise<void>;
};

const segmentAt = (seq: number) => Math.floor(seq / TIMELINE_SEGMENT_TURNS);
const fileOf = (dir: string, generation: string, segment: number) => join(dir, generation, `${segment}.jsonl`);

/**
 * A session's stored turns (`TimelineTurnStore`), beside its checkpoint: `<dir>/<generation>/<segment>.jsonl`, one turn
 * or one item's pictures a line, and the generation's directory of them (@@@turn-directory), by which every read finds
 * the lines it is of. Only the fold process writes here; a reader (the index worker) may read at any time.
 * @@@segment-lines - a line is there once its newline is: a reader leaves out a last line without one (still being
 * written, or cut by a crash), and the next append removes such a line before it adds its own. Nothing past the
 * checkpoint's count is read, so a line lost that way is folded again.
 */
export function createTurnStore(dir: string): TurnStore {
  /** A generation's directory, and the segments it covers whole: this process alone adds to them, and covers what it adds. */
  type Known = { readonly directory: TurnDirectory; readonly covered: Set<number> };
  const known = new Map<string, Known>();
  const knownOf = (generation: string): Known => {
    let one = known.get(generation);
    if (!one) known.set(generation, one = { directory: new TurnDirectory(join(dir, generation)), covered: new Set() });
    return one;
  };
  /**
   * What `run` reads by the directory. What is known of the directory holds for that one alone: when another is in its
   * place (`DirectoryRenewed`), both go, and the read starts over from the segment files.
   */
  const lookUp = async <T>(generation: string, run: (known: Known) => Promise<T>): Promise<T> => {
    for (let renewed = 0; ; renewed += 1) {
      const one = knownOf(generation);
      try { return await run(one); }
      catch (error) {
        if (!(error instanceof DirectoryRenewed) || renewed === RENEWALS) throw error;
        if (known.get(generation) === one) known.delete(generation);
      }
    }
  };
  const busy = new Map<string, Promise<unknown>>();
  /** One at a time on a segment: its append, and the directory catching up with its file. */
  const alone = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const next = (busy.get(key) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => {}).then(() => { if (busy.get(key) === settled) busy.delete(key); });
    busy.set(key, settled);
    return next;
  };

  const coverSegment = async (generation: string, segment: number, { directory, covered }: Known): Promise<void> => {
    if (covered.has(segment)) return;
    await alone(`${generation}/${segment}`, async () => {
      if (covered.has(segment)) return;
      const { size } = await stat(fileOf(dir, generation, segment));
      const reached = directory.covered(segment);
      const afresh = reached > size;
      const from = afresh ? 0 : reached;
      if (from < size || afresh) {
        const handle = await open(fileOf(dir, generation, segment), 'r');
        try {
          const turns = new Map<number, TurnLine>();
          const pictures = new Map<string, TimelineSegment['images'][number][1]>();
          let to = from;
          for await (const line of finishedLines(handle, from)) {
            const one = JSON.parse(line.bytes.toString('utf8')) as StoredLine;
            if (one.turn) turns.set(one.turn.seq, { seq: one.turn.seq, at: line.at, size: line.bytes.length, facts: turnFacts(one as StoredTurn) });
            if (one.image) pictures.set(...one.image);
            to = line.at + line.bytes.length + 1;
          }
          directory.write(segment, from, to, [...turns.values()], [...pictures], afresh);
        } finally { await handle.close(); }
      }
      covered.add(segment);
    });
  };

  /** The newest segment first: a page asked for meanwhile is most likely of it, and finds it covered. */
  const coverBetween = async (generation: string, from: number, to: number, one: Known): Promise<void> => {
    for (let segment = segmentAt(to - 1); segment >= segmentAt(from) && to > from; segment -= 1) await coverSegment(generation, segment, one);
  };

  return {
    async append(generation, segment, data) {
      await mkdir(join(dir, generation), { recursive: true });
      await alone(`${generation}/${segment}`, async () => {
        const handle = await open(fileOf(dir, generation, segment), 'a+');
        try {
          const from = await cutUnfinishedLine(handle);
          let at = from;
          const turns: TurnLine[] = [];
          // @@@segment-write - lines go to disk a few MB at a write, not one write per turn: a fold reads turns faster than
          // one write each takes, and the turns waiting for their segment's write are held until it is done (12-17: a 1 GB
          // record held ~6,500 turns, 400 MB, at the end of its first read).
          let batch: string[] = [];
          let size = 0;
          const flush = async () => { if (batch.length > 0) await handle.write(batch.join('')); batch = []; size = 0; };
          const add = async (line: string) => {
            at += Buffer.byteLength(line);
            // A line as long as a batch goes alone: joined to others it would be copied once more.
            if (line.length >= WRITE_BATCH_CHARS) { await flush(); await handle.write(line); return; }
            batch.push(line);
            size += line.length;
            if (size >= WRITE_BATCH_CHARS) await flush();
          };
          for (const one of data.turns) {
            const start = at;
            await add(`${JSON.stringify({ turn: one.turn, ...(one.native ? { native: one.native } : {}) })}\n`);
            turns.push({ seq: one.turn.seq, at: start, size: at - start - 1, facts: turnFacts(one) });
          }
          for (const image of data.images) await add(`${JSON.stringify({ image })}\n`);
          await flush();
          await lookUp(generation, async ({ directory, covered }) => {
            // Not covered up to here: the directory reads the file on when something in it is asked for.
            if (!directory.write(segment, from, at, turns, data.images)) covered.delete(segment);
          });
        } finally {
          await handle.close();
        }
      });
    },
    async has(generation, segment) {
      return stat(fileOf(dir, generation, segment)).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });
    },
    async read(generation, from, to) {
      const spans = await lookUp(generation, async (one) => { await coverBetween(generation, from, to, one); return one.directory.spans(from, to); });
      const out: StoredTurn[] = [];
      for await (const line of readTurnLines(dir, generation, spans)) out.push(line.stored);
      return out;
    },
    outline: (generation, from, to) => lookUp(generation, async (one) => {
      await coverBetween(generation, from, to, one);
      return one.directory.outline(from, to);
    }),
    began: (generation, segment) => lookUp(generation, async (one) => {
      await coverSegment(generation, segment, one);
      return one.directory.began(segment);
    }),
    find: (generation, name, below) => lookUp(generation, async (one) => {
      // The newest first: a segment not covered yet is read only once every newer one is known not to hold it.
      for (let top = segmentAt(below - 1); top >= 0;) {
        let low = top;
        while (low > 0 && one.covered.has(low)) low -= 1;
        await coverSegment(generation, low, one);
        const found = one.directory.find(name, low * TIMELINE_SEGMENT_TURNS, below);
        if (found !== null) return found;
        top = low - 1;
      }
      return null;
    }),
    pictures: (generation, seq, itemId) => lookUp(generation, async (one) => {
      await coverSegment(generation, segmentAt(seq), one);
      return one.directory.pictures(itemId);
    }),
    echoes: (generation, input, from, to) => lookUp(generation, async (one) => {
      await coverBetween(generation, from, to, one);
      return one.directory.echoes(input, from, to);
    }),
    cover: (generation, count) => lookUp(generation, async (one) => {
      await coverBetween(generation, 0, count, one);
      one.directory.check();
    }),
  };
}

/** The turns of these lines, one read and held at a time. */
export async function* readTurnLines(dir: string, generation: string, spans: readonly TurnSpan[]): AsyncGenerator<{ stored: StoredTurn; bytes: number }> {
  let handle: FileHandle | null = null;
  let opened = -1;
  try {
    for (const { seq, segment, at, size } of spans) {
      if (segment !== opened) {
        await handle?.close();
        handle = await open(fileOf(dir, generation, segment), 'r');
        opened = segment;
      }
      const { bytesRead, buffer } = await handle!.read(Buffer.allocUnsafe(size), 0, size, at);
      if (bytesRead !== size) throw new Error(`stored turn ${seq}: ${bytesRead} of ${size} bytes at ${at} of segment ${segment}`);
      yield { stored: JSON.parse(buffer.toString('utf8')) as StoredTurn, bytes: size };
    }
  } finally { await handle?.close(); }
}

/** The file's lines from `from` on that end in a newline, one at a time, each where it starts. */
async function* finishedLines(handle: FileHandle, from: number): AsyncGenerator<{ bytes: Buffer; at: number }> {
  let pending: Buffer[] = [];
  let position = from;
  let at = from;
  for (;;) {
    const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(READ_CHUNK), 0, READ_CHUNK, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    const chunk = buffer.subarray(0, bytesRead);
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, end));
      const bytes = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
      yield { bytes, at };
      at += bytes.length + 1;
      pending = [];
      start = end + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  }
}

/** A last line without its newline is removed: the append that wrote it did not finish. The file's length then. */
async function cutUnfinishedLine(handle: FileHandle): Promise<number> {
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
  return end;
}

/** Removes every generation but `keep`: only the checkpoint's generation is read again. */
export async function keepTurnGeneration(dir: string, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => name !== keep).map((name) => rm(join(dir, name), { recursive: true, force: true })));
}
