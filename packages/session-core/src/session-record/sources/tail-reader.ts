import { open, stat, type FileHandle } from 'node:fs/promises';
import { watch, type FSWatcher, type Stats } from 'node:fs';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { zstdFrames } from './zstd-frames';
import { ELIDED_PICTURE, PictureElider, elidedBytes } from './picture-elider';
import { openWindowByteSource } from '../window-cache/file-source';

import type { RecordSourceWarn } from './shared';

type TailRestartReason = 'source_replaced' | 'source_unreadable';

export class TailDeliveryError extends Error {
  constructor(cause: unknown) {
    super(`Record delivery failed; reopen from the committed checkpoint: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/**
 * 一块读到的完整行。每段字节区间可以交付多批。
 * `offsets[i]` 是 `lines[i]` 第一个字节在文件里的位置(工具图按它记原文位置,见 `RecordImageRef`)。
 */
type LineSink = (lines: string[], offsets: number[]) => unknown;

type TailReaderEvents = {
  /** 新读到的**完整**行（不含结尾换行；末尾半行留在缓冲里等下一轮）。 */
  onLines(lines: string[], offsets: number[]): unknown;
  /** 文件被截断 / 换了 inode / 读不到了 —— 已读到的东西全部作废。 */
  onRestart(reason: TailRestartReason): void;
  onError?(error: TailDeliveryError): void;
};

async function requireLineBoundary(
  source: Awaited<ReturnType<typeof openWindowByteSource>>,
  offset: number,
  edge: 'begin' | 'end',
): Promise<void> {
  if (offset === 0) return;
  const last = new Uint8Array(1);
  if (await source.read(last, 0, 1, offset - 1) !== 1 || last[0] !== 10) {
    throw new Error(`JSONL prefix does not ${edge} at a record boundary`);
  }
}

function checkPrefixSource(snapshot: { ino: number; size: number }, endByteOffset: number, expectedInode?: number): void {
  if (expectedInode !== undefined && snapshot.ino !== expectedInode) throw new Error('JSONL prefix source was replaced');
  if (endByteOffset > snapshot.size) throw new Error('JSONL prefix extends beyond its source');
}

/** Positional reads stop at the captured exclusive bound even when the file grows. */
async function* positionalChunks(file: FileHandle, from: number, through: number, shortRead: 'allow' | 'reject' = 'reject') {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from < 0 || through < from) {
    throw new RangeError('Invalid JSONL byte range');
  }
  for (let position = from; position < through;) {
    const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, through - position));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (!bytesRead) {
      if (shortRead === 'allow') return;
      throw new Error('JSONL input ended before its byte range');
    }
    position += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
}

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

export class TailReader {
  private offset = 0;
  /**
   * 最后一条**已交付**的行的换行符之后那个字节位置。
   *
   * `offset` 是「读到哪儿了」，按 256KB 一块推进，随时可能停在半个 UTF-8 字符中间；
   * 拿它当续读点，下次从那里开始解码就会在断点处生出替换字符。`lineOffset` 是
   * 「交付到哪儿了」，永远落在行边界上，才是能存下来、下次接着读的那个数。
   */
  private lineOffset = 0;
  private partial = '';
  /**
   * 按字节读、按字符切，中间必须过解码器。
   *
   * 读取窗口按字节切，一个 CJK 字符横跨两次 read 是常态；直接 `buffer.toString('utf8')`
   * 会在断点处各生成一个 U+FFFD，于是记录里凭空多出两个替换字符 —— 那不是显示瑕疵，
   * 是把用户说过的话改掉了。StringDecoder 把半个字符留到下一块。
   */
  private decoder = new StringDecoder('utf8');
  private ino: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private watcher: FSWatcher | null = null;
  /** 正在跑的那一趟读。同一时刻只跑一趟;追到文件尾的人要等它跑完再读一趟。 */
  private inflight: Promise<void> | null = null;
  private stopped = false;
  private missing = false;
  private deliveryFailure?: TailDeliveryError;
  private snapshotInput: Readable | null = null;

  constructor(
    private path: string,
    private readonly pollIntervalMs: number,
    private readonly events: TailReaderEvents,
    private readonly warn: RecordSourceWarn,
    elidePictures = false,
    private readonly applyBlock?: (apply: () => Promise<void>) => Promise<void>,
  ) {
    this.elider = elidePictures ? new PictureElider() : null;
  }

  /** A fill's reader passes most pictures' base64 over (`picture-elider.ts`); `elidedFor` = the read it follows. */
  private readonly elider: PictureElider | null;
  private elidedFor: StringDecoder | null = null;

  /** 此刻盯着的那份文件。分叉串联会把它换掉，所以续读点要连它一起记。 */
  get currentPath(): string {
    return this.path;
  }

  /** Bytes delivered as complete lines, including a restored prefix; no I/O or string scan. */
  get consumedBytes(): number {
    return this.lineOffset;
  }

  /** A sealed ancestor prefix: the caller supplies exclusive byte bounds on complete lines. */
  async readPrefix(endByteOffset: number, sink: LineSink,
    options?: { openTail?: boolean; startByteOffset?: number; expectedInode?: number }): Promise<void> {
    this.assertCheckpointable();
    const start = options?.startByteOffset ?? 0;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endByteOffset) || start < 0 || endByteOffset < start) {
      throw new RangeError('Invalid JSONL prefix bound');
    }
    const source = await openWindowByteSource(this.path);
    try {
      const before = await source.snapshot();
      checkPrefixSource(before, endByteOffset, options?.expectedInode);
      await requireLineBoundary(source, start, 'begin');
      if (!options?.openTail) await requireLineBoundary(source, endByteOffset, 'end');
      // A checkpoint taken inside the first block must identify the file already delivering it.
      this.ino = before.ino;
      this.lineOffset = start;
      this.partial = '';
      this.decoder = new StringDecoder('utf8');
      const buffer = new Uint8Array(Math.min(1024 * 1024, endByteOffset - start));
      for (let position = start; position < endByteOffset;) {
        if (this.stopped) return;
        const got = await source.read(buffer, 0, Math.min(buffer.length, endByteOffset - position), position);
        if (!got) throw new Error('JSONL prefix ended before its bound');
        position += got;
        await this.acceptChunk(buffer.subarray(0, got), sink);
      }
      if (!options?.openTail) await this.acceptChunk(null, sink);
      const after = await source.snapshot();
      if (after.sourceInstance !== before.sourceInstance || after.size < endByteOffset || (!options?.openTail && this.partial.length)) {
        throw new Error('JSONL prefix changed while being read');
      }
    } finally { await source.close(); }
    if (options?.openTail && !this.stopped) {
      // Prime the live cursor at the last complete line, preserving a writer's unfinished UTF-8/JSON tail.
      const info = await stat(this.path);
      const ready = await this.resumeFrom({ ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset: this.lineOffset }, sink);
      if (!ready) throw new Error('Native record changed before its indexed tail was opened');
    }
  }

  /** 换一份文件（claude 的分叉串联会把尾读交接到链条最后一份上）。 */
  retarget(path: string): void {
    if (path === this.path) return;
    this.path = path;
    this.offset = 0;
    this.lineOffset = 0;
    this.partial = '';
    this.decoder = new StringDecoder('utf8');
    this.ino = null;
    this.missing = false;
    this.rewatch();
  }

  /** Prime a new reader from the captured on-disk extent, one block at a time. */
  async readInitial(mode: 'live' | 'snapshot', sink: LineSink): Promise<void> {
    if (mode === 'snapshot' && this.path.endsWith('.zst')) {
      await this.readCompressedFrames(sink);
      return;
    }
    await this.readInto(sink);
    if (mode === 'live') return;
    await this.acceptChunk(null, sink);
    // Ignore the crashed writer's final fragment in a frozen plain JSONL snapshot.
    if (this.partial.length) this.warn('Ignored unterminated JSONL snapshot fragment', { bytes: Buffer.byteLength(this.partial) });
    this.partial = '';
  }

  private async readCompressedFrames(sink: LineSink): Promise<void> {
    const file = await open(this.path, 'r');
    let decoded = 0n;
    try {
      const { size } = await file.stat();
      if (size === 0) throw new Error('Empty zstd snapshot');
      // Node 24 can finish a truncated stream without error. Prove each frame envelope and declared size too.
      for await (const frame of zstdFrames(file, size)) {
        if (this.stopped) throw new Error('Record snapshot stopped');
        const input = Readable.from(positionalChunks(file, frame.start, frame.end + 1), { objectMode: false });
        this.snapshotInput = input;
        let frameBytes = 0n;
        await pipeline(input, createZstdDecompress(), async (chunks: AsyncIterable<Buffer>) => {
          for await (const chunk of chunks) {
            frameBytes += BigInt(chunk.length);
            await this.acceptChunk(chunk, sink);
          }
        });
        if (frame.contentSize !== null && frame.contentSize !== frameBytes) throw new Error('Zstd frame content size mismatch');
        decoded += frameBytes;
      }
      if (size > 0 && decoded === 0n) throw new Error('Non-empty zstd snapshot decoded no content');
      await this.acceptChunk(null, sink);
      if (this.partial.length) throw new Error('Incomplete zstd JSONL snapshot line');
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
    this.assertCheckpointable();
    let info: Stats;
    try {
      info = await stat(this.path);
    } catch {
      return false;
    }
    this.assertCheckpointable();
    const usable =
      info.ino === resume.ino &&
      info.size >= resume.size &&
      info.mtimeMs >= resume.mtimeMs &&
      resume.lineOffset <= info.size;
    // ❌ 续不上时这里**不读**:调用方还要先把上层那份装回去的状态作废掉,
    // 顺序反了就会「整份重读的内容被旧去重表全吃掉」,留下一份过期且不再更新的历史。
    if (!usable) return false;
    this.offset = resume.lineOffset;
    this.lineOffset = resume.lineOffset;
    this.partial = '';
    this.decoder = new StringDecoder('utf8');
    this.ino = info.ino;
    this.missing = false;
    await this.readInto(sink, this.events.onRestart);
    return true;
  }

  /** The sink or decoder may have applied only part of a rejected block. Reopen before publishing another cursor. */
  private assertCheckpointable(): void {
    if (this.deliveryFailure) throw this.deliveryFailure;
  }

  /** 此刻的续读点。文件还没读过（或读不到）时返回 null。 */
  async resumePoint(): Promise<TailResume | null> {
    this.assertCheckpointable();
    if (this.ino === null) return null;
    const ino = this.ino, lineOffset = this.lineOffset;
    const info = await stat(this.path).catch(() => null);
    this.assertCheckpointable();
    if (info?.ino !== ino) return null;
    return { ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset };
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
    if (this.stopped || this.inflight || this.deliveryFailure) return;
    try { await this.run(); }
    catch (error) { if (!this.deliveryFailure) throw error; }
  }

  /**
   * 追到此刻的文件尾:等正在跑的那一趟读完(它开始时文件里还没有的行它读不到),再读一趟。
   * 返回时这一刻之前写进文件的每一行都已交给 `onLines`。
   */
  async catchUp(): Promise<void> {
    while (this.inflight) await this.inflight;
    this.assertCheckpointable();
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
      await this.readInto((lines, offsets) => this.events.onLines(lines, offsets),
        reason => this.events.onRestart(reason));
    } catch (error) {
      if (this.deliveryFailure || this.pollIntervalMs === 0) throw error;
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
    if (this.stopped) return;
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

  /** 读增量到 `sink`，换代时先让订阅者清空旧状态。 */
  private async readInto(sink: LineSink, restarted?: (reason: TailRestartReason) => void): Promise<void> {
    let info: Stats;
    try {
      info = await stat(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return this.noteDisappearance(restarted);
    }

    const replaced = this.missing || (this.ino !== null && info.ino !== this.ino) || info.size < this.offset;
    this.missing = false;
    if (replaced) await this.resetPosition(info.ino, 'source_replaced', restarted);
    else this.ino = info.ino;
    if (this.stopped || info.size <= this.offset) return;

    let handle: FileHandle;
    try { handle = await open(this.path, 'r'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return this.noteDisappearance(restarted);
    }
    try {
      for await (const chunk of positionalChunks(handle, this.offset, info.size, 'allow')) {
        await this.acceptChunk(chunk, sink);
        this.offset += chunk.length;
        if (this.stopped) break;
      }
    } finally {
      await handle.close();
    }
  }

  private async noteDisappearance(restarted?: (reason: TailRestartReason) => void): Promise<void> {
    if (this.missing) return;
    this.missing = true;
    if (this.ino !== null) await this.resetPosition(null, 'source_unreadable', restarted);
  }

  private async resetPosition(ino: number | null, reason: TailRestartReason, restarted?: (reason: TailRestartReason) => void): Promise<void> {
    await this.withBlock(async () => {
      this.ino = ino;
      this.offset = 0;
      this.lineOffset = 0;
      this.partial = '';
      this.decoder = new StringDecoder('utf8');
      restarted?.(reason);
    });
  }

  private withBlock(apply: () => Promise<void>): Promise<void> {
    return this.applyBlock ? this.applyBlock(apply) : apply();
  }

  private async acceptChunk(chunk: Uint8Array | null, sink: LineSink): Promise<void> {
    await this.withBlock(async () => {
      if (this.stopped) return;
      this.assertCheckpointable();
      try {
        await this.acceptText(chunk === null ? this.decoder.end() : this.decoder.write(chunk), sink);
      } catch (cause) {
        const failure = this.deliveryFailure = cause instanceof TailDeliveryError ? cause : new TailDeliveryError(cause);
        this.stop();
        this.events.onError?.(failure);
        throw cause;
      }
    });
  }

  private async acceptText(text: string, sink: LineSink): Promise<void> {
    if (this.elider) {
      // Every read starts with a fresh decoder, at `lineOffset` with nothing partial.
      if (this.elidedFor !== this.decoder) { this.elidedFor = this.decoder; this.elider.restart(this.lineOffset + Buffer.byteLength(this.partial, 'utf8')); }
      text = this.elider.write(text);
    }
    // A line longer than a read arrives in many pieces; joining and splitting on each one is quadratic in its length.
    if (!text.includes('\n')) { this.partial += text; return; }
    const parts = (this.partial + text).split('\n');
    this.partial = parts.pop() ?? '';
    const lines: string[] = [], offsets: number[] = [];
    for (const part of parts) {
      if (part.trim()) { lines.push(part); offsets.push(this.lineOffset); }
      this.lineOffset += Buffer.byteLength(part, 'utf8') + 1 + (this.elider && part.includes(ELIDED_PICTURE) ? elidedBytes(part) : 0);
    }
    if (lines.length > 0) await sink(lines, offsets);
  }
}
