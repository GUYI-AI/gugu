import { openRecord as open } from '@gugu/core/local/files/openChecked';
import { stat, type FileHandle } from 'node:fs/promises';
import { constants, createReadStream, watch, type FSWatcher, type ReadStream, type Stats } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { zstdFrames } from './zstd-frames';
import { openWindowByteSource } from '../window-cache/file-source';

import type { RecordSourceWarn } from './shared';
import { JsonlLines, type LineSink } from './jsonl-lines';

/** Opened for reading without waiting: a named pipe at the path opens at once rather than holding a thread for a writer. */
const READ_NOW = constants.O_RDONLY | constants.O_NONBLOCK;
/** How much of the file one read takes: its lines are handed on before the next is read, never the whole increment. */
const SEGMENT_BYTES = 1 << 20;

type TailRestartReason = 'source_replaced' | 'source_unreadable';

type TailReaderEvents = {
  /** 新读到的**完整**行（不含结尾换行；末尾半行留在缓冲里等下一轮）。 */
  onLines(lines: string[], offsets: number[]): void;
  /** 文件被截断 / 换了 inode / 读不到了 —— 已读到的东西全部作废。 */
  onRestart(reason: TailRestartReason): void;
};

/**
 * 单文件尾读器：**轮询是主，fs.watch 是加速**。
 *
 * 为什么不能只挂 fs.watch：它在 overlayfs / 网络盘 / 某些容器 runtime 上会静默失效 ——
 * 不抛错、不报警，就是永远不来事件。那种失效在界面上表现为「这个会话不动了」，
 * 和 agent 真的没说话完全无法区分。所以可见延迟的上界由轮询给，watch 只负责把
 * 常见情况从"最多一个节拍"压到"几乎立刻"。
 */
/** 尾读器此刻的续读点：从这里接着读，读到的第一个字节就是某一行的开头。 */
export type TailResume = {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  /** 上一条完整行的换行符之后那个字节位置。❌ 不是 `offset` —— 那可能停在半个字符中间。 */
  readonly lineOffset: number;
};

/**
 * How far each file is read, by path, and which files a directory scan finds: the first reader of a file fixes it at
 * the file's length then, and the first scan fixes what it found; every reader given the same bounds reads that far and
 * finds those files, no more. Two folds of one session read alike however it grows meanwhile. Keyed by path, not by
 * file: a file replaced in between is read to the bound of the one it replaced.
 */
export class ReadBounds {
  private readonly sizes = new Map<string, number>();
  private readonly scans = new Map<string, Promise<readonly string[]>>();

  /** How far `path` is read, its length now being `size`. */
  size(path: string, size: number): number {
    const fixed = this.sizes.get(path);
    if (fixed === undefined) { this.sizes.set(path, size); return size; }
    return Math.min(fixed, size);
  }

  /** What the scan named `key` finds: `scan()` the first time, then the same paths (each one's length fixed by it). */
  found(key: string, scan: () => Promise<readonly string[]>): Promise<readonly string[]> {
    // The scan itself is kept, not its result: readers that ask while it runs wait for the same one.
    let fixed = this.scans.get(key);
    if (!fixed) this.scans.set(key, fixed = scan());
    return fixed;
  }
}

export class TailReader {
  private offset = 0;
  /**
   * 切行，`lines.lineOffset` 是最后一条**已交付**的行的换行符之后那个字节位置。
   *
   * `offset` 是「读到哪儿了」，按 256KB 一块推进，随时可能停在半个 UTF-8 字符中间；`lineOffset` 是
   * 「交付到哪儿了」，永远落在行边界上，才是能存下来、下次接着读的那个数。按字节切行再整行解码
   * （`jsonl-lines.ts`），所以横跨两次 read 的字符不会被拆成两个替换字符。
   */
  private lines = new JsonlLines();
  private ino: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private watcher: FSWatcher | null = null;
  /** 正在跑的那一趟读。同一时刻只跑一趟;追到文件尾的人要等它跑完再读一趟。 */
  private inflight: Promise<void> | null = null;
  private stopped = false;
  private missing = false;
  private snapshotInput: ReadStream | null = null;

  constructor(
    private path: string,
    private readonly pollIntervalMs: number,
    private readonly events: TailReaderEvents,
    private readonly warn: RecordSourceWarn,
    private readonly bounds?: ReadBounds
  ) {}

  /** 此刻盯着的那份文件。分叉串联会把它换掉，所以续读点要连它一起记。 */
  get currentPath(): string {
    return this.path;
  }

  /** Bytes delivered as complete lines, including a restored prefix; no I/O or string scan. */
  get consumedBytes(): number {
    return this.lines.lineOffset;
  }

  /** A sealed ancestor prefix: the caller supplies an exclusive byte bound, never an ordinal or EOF scan. */
  async readPrefix(endByteOffset: number, sink: LineSink): Promise<void> {
    if (!Number.isSafeInteger(endByteOffset) || endByteOffset < 0) throw new RangeError('Invalid JSONL prefix bound');
    const source = await openWindowByteSource(this.path);
    try {
      const before = await source.snapshot();
      if (endByteOffset > before.size) throw new Error('JSONL prefix extends beyond its source');
      const last = new Uint8Array(1);
      if (endByteOffset > 0 && (await source.read(last, 0, 1, endByteOffset - 1) !== 1 || last[0] !== 10)) {
        throw new Error('JSONL prefix does not end at a record boundary');
      }
      const buffer = new Uint8Array(Math.min(64 * 1024, endByteOffset));
      for (let position = 0; position < endByteOffset;) {
        if (this.stopped) return;
        const got = await source.read(buffer, 0, Math.min(buffer.length, endByteOffset - position), position);
        if (!got) throw new Error('JSONL prefix ended before its bound');
        position += got;
        this.lines.push(buffer.subarray(0, got), sink);
      }
      const after = await source.snapshot();
      if (after.sourceInstance !== before.sourceInstance || after.size < endByteOffset || this.lines.pendingBytes) {
        throw new Error('JSONL prefix changed while being read');
      }
    } finally { await source.close(); }
  }

  /** 换一份文件（claude 的分叉串联会把尾读交接到链条最后一份上）。 */
  /** The length read to: the file's, or the one its bounds fixed (`ReadBounds`). */
  private bounded(size: number): number {
    return this.bounds ? this.bounds.size(this.path, size) : size;
  }

  retarget(path: string): void {
    if (path === this.path) return;
    this.path = path;
    this.offset = 0;
    this.lines.reset();
    this.ino = null;
    this.missing = false;
    this.rewatch();
  }

  /**
   * 整份读一遍，**按块**交出去，并把游标钉在已读末尾。
   *
   * ❌ 不返回"全部行"的数组：本机最大的一份 codex rollout 是 54MB，一次性堆成字符串数组
   * 再解码，峰值内存是文件的好几倍 —— 这条代码跑在 Electron 主进程里，那一下会把
   * 宿主连同它承载的所有会话一起拖垮。按块交出去让每一块用完就能回收。
   */
  async readFromStart(sink: LineSink): Promise<void> {
    this.offset = 0;
    this.lines.reset();
    this.ino = null;
    this.missing = false;
    await this.readInto(sink);
  }

  /** A complete historical archive, streamed through the same line splitter without tail-follow. */
  async readSnapshot(sink: LineSink): Promise<void> {
    if (!this.path.endsWith('.zst')) {
      await this.readFromStart(sink);
      // JSONL records end at a newline. A crashed writer's final fragment is not a record.
      if (this.lines.pendingBytes) this.warn('Ignored unterminated JSONL snapshot fragment', { bytes: this.lines.pendingBytes });
      this.lines.reset(this.lines.lineOffset);
      return;
    }
    this.lines.reset();
    const file = await open(this.path, 'r');
    let decoded = 0n;
    try {
      const { size } = await file.stat();
      if (size === 0) throw new Error('Empty zstd snapshot');
      // Node 24 can finish a truncated stream without error. Prove each frame envelope and declared size too.
      for await (const frame of zstdFrames(file, size)) {
        if (this.stopped) throw new Error('Record snapshot stopped');
        const input = createReadStream(this.path, { fd: file.fd, autoClose: false, start: frame.start, end: frame.end });
        this.snapshotInput = input;
        let frameBytes = 0n;
        await pipeline(input, createZstdDecompress(), async (chunks: AsyncIterable<Buffer>) => {
          for await (const chunk of chunks) {
            frameBytes += BigInt(chunk.length);
            this.lines.push(chunk, sink);
          }
        });
        if (frame.contentSize !== null && frame.contentSize !== frameBytes) throw new Error('Zstd frame content size mismatch');
        decoded += frameBytes;
      }
      if (size > 0 && decoded === 0n) throw new Error('Non-empty zstd snapshot decoded no content');
      if (this.lines.pendingBytes) throw new Error('Incomplete zstd JSONL snapshot line');
    } finally {
      this.snapshotInput = null;
      await file.close();
    }
  }

  /**
   * 从上次停下的地方接着读。
   *
   * 先自己核一遍这个续读点还成不成立：同一个 inode、文件没变短、mtime 没往回走。
   * 有一条对不上就当没给过它，整份重读 —— ❌ 不许勉强接着读，接错了拼出来的是
   * 一份**缺了中间**的记录，而它不报错、界面上和"读得慢"分不出来。
   *
   * @returns 真的续上了 = true；续不上 = false（**什么都没读**，由调用方决定怎么重来）。
   */
  async resumeFrom(resume: TailResume, sink: LineSink): Promise<boolean> {
    let info: Stats;
    try {
      info = await stat(this.path);
    } catch {
      return false;
    }
    const usable =
      info.ino === resume.ino &&
      info.size >= resume.size &&
      info.mtimeMs >= resume.mtimeMs &&
      resume.lineOffset <= info.size;
    // ❌ 续不上时这里**不读**:调用方还要先把上层那份装回去的状态作废掉,
    // 顺序反了就会「整份重读的内容被旧去重表全吃掉」,留下一份过期且不再更新的历史。
    if (!usable) return false;
    this.offset = resume.lineOffset;
    this.lines.reset(resume.lineOffset);
    this.ino = info.ino;
    this.missing = false;
    await this.readInto(sink);
    return true;
  }

  /** 此刻的续读点。文件还没读过（或读不到）时返回 null。 */
  async resumePoint(): Promise<TailResume | null> {
    if (this.ino === null) return null;
    try {
      const info = await stat(this.path);
      if (info.ino !== this.ino) return null;
      return { ino: this.ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset: this.lines.lineOffset };
    } catch {
      return null;
    }
  }

  start(): void {
    if (this.stopped || this.pollIntervalMs === 0) return;
    this.timer = setInterval(() => void this.pump(), this.pollIntervalMs);
    this.timer.unref?.();
    this.rewatch();
  }

  stop(): void {
    this.stopped = true;
    this.snapshotInput?.destroy();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
  }

  /** 立刻对账一次。测试直接调它，免得把用例时长押在轮询节拍上。 */
  async pump(): Promise<void> {
    if (this.stopped || this.inflight) return;
    await this.run();
  }

  /**
   * 追到此刻的文件尾:等正在跑的那一趟读完(它开始时文件里还没有的行它读不到),再读一趟。
   * 返回时这一刻之前写进文件的每一行都已交给 `onLines`。
   */
  async catchUp(): Promise<void> {
    while (this.inflight) await this.inflight;
    if (this.stopped) return;
    await this.run();
  }

  private run(): Promise<void> {
    const run = this.readOnce().finally(() => {
      if (this.inflight === run) this.inflight = null;
    });
    this.inflight = run;
    return run;
  }

  private async readOnce(): Promise<void> {
    try {
      // restart 在任何一行之前送达:它在打开文件、读第一个字节之前就定了(`look`)。
      const look = await this.look();
      if (!look.handle) {
        if (look.restart && !this.stopped) this.events.onRestart(look.restart);
        return;
      }
      const { handle, size } = look;
      try {
        // A reader stopped while it looked hands nothing over: whoever stopped it reads those lines again.
        if (this.stopped) return;
        if (look.restart) this.events.onRestart(look.restart);
        let more = true;
        while (more && !this.stopped) {
          const batches: Array<[string[], number[]]> = [];
          more = await this.readSegment(handle, size, (lines, offsets) => batches.push([lines, offsets]));
          // A batch can stop the reader (a fork read again from the start): the batches after it are read again too.
          for (const [lines, offsets] of batches) {
            if (this.stopped) return;
            this.events.onLines(lines, offsets);
          }
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (this.pollIntervalMs === 0) throw error; // The external event owner reports this failure.
      // 读一次失败不等于这份记录没了（EMFILE、临时 EACCES 都会这样）：报出来，下个节拍再试。
      this.warn('尾读失败，将在下个轮询节拍重试', {
        path: this.path,
        error: (error as Error).message
      });
    }
  }

  private rewatch(): void {
    this.watcher?.close();
    this.watcher = null;
    // 0: the owner drives the reads (`tailDriver: 'external'`), and nothing here watches, as in `start`.
    if (this.stopped || this.pollIntervalMs === 0) return;
    try {
      this.watcher = watch(this.path, { persistent: false }, () => void this.pump());
      // watch 自己出错只降级成"纯轮询"，不能把整条时间线带走。
      this.watcher.on('error', (error) => {
        this.warn('fs.watch 失效，退回纯轮询', {
          path: this.path,
          error: (error as Error).message
        });
        this.watcher?.close();
        this.watcher = null;
      });
    } catch {
      // 文件还没出现 / 平台不支持：轮询照常跑。
    }
  }

  /**
   * 读增量到 `sink`,一段一段地读(`readSegment`)。返回非 null 表示这份文件已经不是原来那份了。
   */
  private async readInto(sink: LineSink): Promise<TailRestartReason | null> {
    const look = await this.look();
    if (!look.handle) return look.restart;
    try {
      while (await this.readSegment(look.handle, look.size, sink));
    } finally {
      await look.handle.close();
    }
    return look.restart;
  }

  /**
   * The file as it is now, opened: whether it is still the one read (`restart` when not, read again from its start) and
   * how far it goes. @@@one-file - its identity and size come from the handle the bytes are read through, never from a
   * second look up of the path, which a rename between the two would point at another file.
   */
  private async look(): Promise<{ handle: FileHandle; size: number; restart: TailRestartReason | null } | { handle: null; restart: TailRestartReason | null }> {
    let handle;
    try {
      handle = await open(this.path, READ_NOW);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw error;
      // 只在"从有到无"的那一次报 restart：文件一直不在时反复报会把上层的重载打成死循环。
      if (this.missing || this.offset === 0) {
        this.missing = true;
        return { handle: null, restart: null };
      }
      this.missing = true;
      return { handle: null, restart: 'source_unreadable' };
    }
    try {
      const info = await handle.stat();
      let restart: TailRestartReason | null = null;
      if (this.missing) {
        restart = 'source_replaced';
      } else if (this.ino !== null && info.ino !== this.ino) {
        restart = 'source_replaced';
      } else if (info.size < this.offset) {
        // 变短只可能是被截断/重写：已读的偏移量对新内容毫无意义。
        restart = 'source_replaced';
      }
      if (restart) {
        this.offset = 0;
        this.lines.reset();
      }
      this.missing = false;
      this.ino = info.ino;
      return { handle, size: this.bounded(info.size), restart };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** One segment (`SEGMENT_BYTES` at most) of what `size` holds past `offset`, its lines to `sink`; whether more is left. */
  private async readSegment(handle: FileHandle, size: number, sink: LineSink): Promise<boolean> {
    const want = Math.min(SEGMENT_BYTES, size - this.offset);
    if (want <= 0) return false;
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(want), 0, want, this.offset);
    if (bytesRead === 0) return false;
    this.offset += bytesRead;
    this.lines.push(buffer.subarray(0, bytesRead), sink);
    return this.offset < size;
  }
}
