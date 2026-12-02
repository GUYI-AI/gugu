import type { RecordArchiveBudget, RecordEntry, SessionRecordLocator, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { jsonlCheckAt, locateImages } from './record-images';
import { initialTree, keepNode, markTurn, type RecordNode, type TreeState } from './record-tree';
import { emitJsonLines, pollInterval, SessionRecordNotWrittenError, warnOf, type SessionRecordSourceOptions } from './shared';
import { TailReader, type TailResume } from './tail-reader';
import { stat } from 'node:fs/promises';
import type { CodexRecordEvents } from './codex-record-events';

/** Tail an append-only JSONL record using the format's locator, decoder and saved state. */
type JsonlTailFormat<S> = {
  /** 写进告警和 fingerprint 里的那一家。 */
  name: string;
  /** 续读点里这份数据的版本。形状或读法变了就升，老存档一律作废重读。 */
  resumeVersion: number;
  resolve(): Promise<string>;
  /** Native event owner for formats that must never start TailReader's polling driver. */
  watch?(failed: (error: unknown) => void): CodexRecordEvents;
  /** Resolve the file again on catch-up, because a revert may continue the record elsewhere. */
  continuesElsewhere?: true;
  /** A live read can wait for the record to appear after SessionRecordNotWrittenError. */
  awaitsRecord?: true;
  /** Immutable ancestors, each cut at its child's file-local byte boundary; only the resolved file is tail-followed. */
  prefixes?(path: string): Promise<ReadonlyArray<{ path: string; endByteOffset: number }>>;
  /** 从头读时的状态。文件被换掉、整份重读时回到它。 */
  initial(): S;
  /** 一条记录 → 条目;回 null = 坏行。`state` 可以就地改。 */
  decode(record: Record<string, unknown>, state: S): RecordEntry[] | null;
  /** A copy of `state` that later decoding cannot change (a fill read keeps one per line); default structuredClone. */
  snapshot?(state: S): S;
  /** The native children `state` already knows (`SessionRecordSource.childIdsAt`). */
  childIds?(state: S): string[];
  /** Tree position, if any. Called before decoding so an abandoned branch can be skipped. */
  node?(record: Record<string, unknown>, state: S): RecordNode | null;
};

/** The format's own state and the tree's, read and resumed together. */
type Tracked<S> = { format: S; tree: TreeState };

type ResumeData<S> = { version: number; path: string; tail: TailResume; state: Tracked<S>; prefixBytes?: number };

export function createJsonlTailSource<S>(
  locator: SessionRecordLocator,
  options: SessionRecordSourceOptions | undefined,
  adapter: JsonlTailFormat<S>
): SessionRecordSource {
  return new JsonlTailSource(options, adapter).source(locator);
}

class JsonlTailSource<S> {
  private readonly warn: ReturnType<typeof warnOf>;
  private reader: TailReader | null = null;
  private path: string | null = null;
  private state: Tracked<S>;
  private sink: SessionRecordSourceEvents | null = null;
  private stopped = false;
  private prefixBytes = 0;
  /** Initial decoder state during a fork replay. */
  private seed: Tracked<S> | null = null;
  /** A read from `start` is running: a fork it finds is read again once it ends (`readAgain`). */
  private reading = false;
  /** A read again that a tailed fork started; `catchUp` waits for it. */
  private again: Promise<void> | null = null;
  private recordEvents: CodexRecordEvents | null = null;
  private failure: unknown;
  /** The record is not written yet (`awaitsRecord`): catching up looks for it. */
  private awaiting = false;

  constructor(private readonly options: SessionRecordSourceOptions | undefined, private readonly adapter: JsonlTailFormat<S>) {
    this.warn = warnOf(options);
    this.state = this.initialState();
  }

  source(locator: SessionRecordLocator): SessionRecordSource {
    const { adapter } = this;
    const { childIds } = adapter;
    return {
      locator,
      start: (events, resume) => this.start(events, resume),
      catchUp: () => this.catchUp(),
      startingAt: (position, at) => this.startingAt(position, at),
      ...(adapter.awaitsRecord ? { awaiting: () => this.awaiting } : {}),
      recordPath: this.recordPath,
      checkAt: async (position) => { const found = await this.recordPath(); return found ? jsonlCheckAt(found, position) : null; },
      ...(childIds ? { childIdsAt: (at: unknown) => childIds((at as Tracked<S>).format) } : {}),
      stamp: async () => {
        const found = await this.recordPath();
        if (!found) return null;
        const info = await stat(found);
        return `${found}:${info.ino}:${info.size}:${info.mtimeMs}`;
      },
      resumePoint: (budget) => this.resumePoint(budget),
      stop: () => this.stop(),
    };
  }

  private readonly recordPath = () => this.adapter.resolve().catch(() => null);

  private async startRecord(events: SessionRecordSourceEvents, resume?: SessionRecordResume) {
    const { adapter, options, warn, emit } = this;
    this.sink = events;
    const found = await adapter.resolve();
    if (this.stopped) return;
    this.path = found;
    this.reader = new TailReader(found, pollInterval(options), {
      onLines: emit,
      onRestart: (reason) => {
        this.state = this.initialState();
        events.onReset(reason);
      },
    }, warn, options?.fill);
    const snapshot = options?.readMode === 'snapshot';
    const saved = snapshot ? undefined : resume?.data as ResumeData<S> | undefined;
    const data = saved?.version === adapter.resumeVersion && saved.path === found ? saved : undefined;
    if (!snapshot) {
      // Restore before resumeFrom decodes intervening lines, so their keys follow the saved keys (#6357).
      this.state = data ? structuredClone(data.state) : this.initialState();
      this.prefixBytes = data?.prefixBytes ?? 0;
    }
    if (!data || !await this.reader.resumeFrom(data.tail, emit)) {
      if (resume) events.onReset('source_replaced');
      this.state = this.initialState();
      if (adapter.prefixes) await this.streamPrefixes(found);
      if (snapshot) return this.reader.readSnapshot(emit);
      await this.reader.readFromStart(emit);
    }
    this.reader.start();
  }

  private readonly failed = (error: unknown) => {
    this.failure = error;
    this.recordEvents?.stop();
    this.reader?.stop();
    this.sink?.onError?.(error);
  };

  private readonly emit = (lines: string[], offsets: number[], file = this.path, seekable = true) => {
    if (this.stopped || !this.sink) return;
    const { adapter, warn } = this;
    const events = this.sink;
    emitJsonLines(lines, adapter.name, warn, (entries) => events.onEntries(entries), this.options?.fill ? this.decodeNoting : (record) => this.decode(record),
      file ? (entries, index) => locateImages(entries, lines[index], offsets[index], file) : undefined, seekable ? offsets : undefined);
    if (!this.reading && this.forkState()) {
      this.again = this.whole(() => this.readAgain(events)).catch((error: unknown) => {
        if (this.adapter.watch) this.failed(error);
        else warn('重读失败', { path: this.path, error: (error as Error).message });
      });
    }
  };

  private async whole(read: () => Promise<void>) {
    this.reading = true;
    try { await read(); } finally { this.reading = false; }
  }

  /** Replay from a fork state discovered by the preceding read. */
  private async readAgain(events: SessionRecordSourceEvents) {
    for (let next = this.forkState(); next && !this.stopped; next = this.forkState()) {
      this.reader?.stop();
      events.onReset('source_replaced');
      this.seed = next;
      try { await this.startRecord(events); } finally { this.seed = null; }
    }
  }

  private async streamPrefixes(found: string) {
    this.prefixBytes = 0;
    for (const prefix of await this.adapter.prefixes?.(found) ?? []) {
      if (this.stopped) return;
      // Filled pictures in another file stay inline: a fill's picture locator belongs to the current record only.
      const prefixReader = new TailReader(prefix.path, pollInterval(this.options), { onLines: () => {}, onRestart: () => {} }, this.warn);
      try { await prefixReader.readPrefix(prefix.endByteOffset, (lines, offsets) => this.emit(lines, offsets, prefix.path, false)); }
      finally { prefixReader.stop(); }
      this.prefixBytes += prefix.endByteOffset;
    }
  }

  // A fill read: every entry carries the state its line was decoded from, so a later read can start at that line.
  private readonly decodeNoting = (record: Record<string, unknown>) => {
    const { snapshot } = this.adapter;
    const { format, tree } = this.state;
    const before = { format: snapshot ? snapshot(format) : structuredClone(format), tree: { ...tree } };
    const entries = this.decode(record);
    for (const entry of entries ?? []) entry.state = before;
    return entries;
  };

  // Wait for the live watcher before reading, then replay any discovered forks before activating it.
  private start(events: SessionRecordSourceEvents, resume?: SessionRecordResume) {
    return this.whole(() => this.startWithRecordEvents(events, resume));
  }

  private async startWithRecordEvents(events: SessionRecordSourceEvents, resume?: SessionRecordResume) {
    const { adapter, options } = this;
    this.recordEvents?.stop();
    this.recordEvents = options?.readMode === 'snapshot' ? null : adapter.watch?.(this.failed) ?? null;
    try {
      await this.recordEvents?.ready();
      try {
        await this.startRecord(events, resume);
        this.awaiting = false;
      } catch (error) {
        this.waitForRecordAfterError(error, resume);
      }
      if (this.recordEvents && this.path) {
        await this.recordEvents.includeFile(this.path);
        // A legacy file may be outside the UUID/date hints. Close that subscription gap once, after ready.
        await this.reader?.catchUp();
      }
      await this.readAgain(events);
      if (this.failure !== undefined) throw this.failure;
      this.recordEvents?.activate((locateAgain) => locateAgain ? this.catchUp() : this.readTail());
    } catch (error) { this.recordEvents?.stop(); this.reader?.stop(); throw error; }
  }

  private waitForRecordAfterError(error: unknown, resume: SessionRecordResume | undefined) {
    // A resume says the record was read before: one that is gone now is a failure, as it always was.
    if (!this.adapter.awaitsRecord || !this.recordEvents || resume || !(error instanceof SessionRecordNotWrittenError)) throw error;
    // Found with its first line still being written: nothing was read from it, so it is looked for again whole.
    this.reader?.stop();
    this.reader = null;
    this.path = null;
    this.awaiting = true;
  }

  private async catchUp() {
    if (this.options?.readMode === 'snapshot') return;
    if (this.adapter.continuesElsewhere && this.sink && (this.path || this.awaiting) && !this.reading) {
      if (await this.followRelocatedRecord(this.sink)) return;
    }
    await this.readTail();
  }

  private async followRelocatedRecord(events: SessionRecordSourceEvents): Promise<boolean> {
    const found = await this.recordPath();
    // Another catch-up can start reading while this one resolves the path.
    if (!found || found === this.path || this.stopped || this.reading) return false;
    this.reader?.stop();
    if (this.path) events.onReset('source_replaced');
    await this.start(events);
    return true;
  }

  private async readTail() {
    await this.reader?.catchUp();
    await this.again;
  }

  // resume-tail: reuse a line's decoder state for plain JSONL. A compressed archive reads from the beginning.
  private async startingAt(position: number, at?: unknown) {
    const found = position > 0 ? await this.recordPath() : null;
    if (!found || found.endsWith('.zst')) return null;
    const info = await stat(found);
    const tail: TailResume = { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset: position };
    const data: ResumeData<S> = { version: this.adapter.resumeVersion, path: found, tail, state: at === undefined ? this.initialState() : at as Tracked<S> };
    return { data, fingerprint: `${this.adapter.name}:${found}:${tail.ino}:${tail.size}:${tail.mtimeMs}` } satisfies SessionRecordResume;
  }

  private async resumePoint(budget?: RecordArchiveBudget) {
    if (!this.reader || !this.path || this.options?.readMode === 'snapshot') return null;
    // Debit before yielding/cloning; native children share this counter.
    const consumedBytes = this.reader.consumedBytes + this.prefixBytes;
    if (budget && (budget.remainingBytes -= consumedBytes) < 0) return null;
    const tail = await this.reader.resumePoint();
    if (!tail) return null;
    if (budget && (budget.remainingBytes -= Math.max(0, tail.lineOffset + this.prefixBytes - consumedBytes)) < 0) return null;
    const data: ResumeData<S> = { version: this.adapter.resumeVersion, path: this.path, tail, state: structuredClone(this.state), ...(this.prefixBytes ? { prefixBytes: this.prefixBytes } : {}) };
    return { data, fingerprint: `${this.adapter.name}:${this.path}:${tail.ino}:${tail.size}:${tail.mtimeMs}` } satisfies SessionRecordResume;
  }

  private initialState(): Tracked<S> {
    return structuredClone(this.seed) ?? { format: this.adapter.initial(), tree: initialTree() };
  }

  private forkState(): Tracked<S> | null {
    const { tree } = this.state;
    return tree.fresh ? { format: this.adapter.initial(), tree: initialTree(tree.forks) } : null;
  }

  private decode(record: Record<string, unknown>): RecordEntry[] | null {
    const { node } = this.adapter;
    const { format, tree } = this.state;
    const line = node?.(record, format);
    if (line && !keepNode(tree, line)) return [];
    const entries = this.adapter.decode(record, format);
    return line && entries ? markTurn(entries, line) : entries;
  }

  private stop() {
    this.stopped = true;
    this.recordEvents?.stop();
    this.reader?.stop();
    this.reader = null;
    this.sink = null;
  }
}
