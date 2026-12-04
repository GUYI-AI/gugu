import { stat } from 'node:fs/promises';
import type {
  RecordArchiveBudget,
  RecordEntry,
  SessionRecordLocator,
  SessionRecordReplay,
  SessionRecordResume,
  SessionRecordSource,
  SessionRecordSourceEvents,
} from '../contract';
import type { CodexRecordEvents } from './codex-record-events';
import { RecordDiskIndex, sourceIndexUnavailable } from './record-disk-index';
import { jsonlCheckAt, locateImages } from './record-images';
import { locateToolOutputs } from './tool-outputs';
import { markTurn, type RecordNode } from './record-tree';
import { boundedReplaySpans, type NativeReplayFile } from './replay-range';
import { emitJsonLines, pollInterval, SessionRecordNotWrittenError, warnOf, type SessionRecordSourceOptions } from './shared';
import { TailReader, type TailDeliveryError, type TailResume } from './tail-reader';

type Prefix = { path: string; endByteOffset: number };
type IndexedPrefix = Prefix & { ino: number; size: number; mtimeMs: number };
type PrefixCursor = { index: number; offset: number };

type JsonlTailFormat<S> = {
  name: string;
  resumeVersion: number;
  resolve(): Promise<string>;
  /** Codex owns its native watcher and can find a new continuation file. */
  watch?(failed: (error: unknown) => void): CodexRecordEvents;
  continuesElsewhere?: true;
  /** Large tool outputs of the followed file are read back from it (`ToolOutputRecord`): only a session's own record, never a subagent's. */
  locatesOutputs?: true;
  awaitsRecord?: true;
  /** Immutable ancestors, each cut at its file-local byte boundary; only the resolved file is followed. */
  prefixes?(path: string): Promise<readonly Prefix[]>;
  initial(): S;
  decode(record: Record<string, unknown>, state: S, index: RecordDiskIndex | null): RecordEntry[] | null;
  snapshot?(state: S): S;
  childIds?(index: RecordDiskIndex, revision: number): string[];
  /** Called on every parsed line, before deciding whether it is on a discarded branch. */
  node?(record: Record<string, unknown>, state: S, index: RecordDiskIndex): RecordNode | null;
};

type DecoderState<S> = { format: S; leaf: string | null; revision: number };
type ResumeData<S> = {
  version: number;
  path: string;
  tail: TailResume;
  state: DecoderState<S>;
  generation?: string;
  prefixBytes?: number;
  prefix?: PrefixCursor;
};
type IndexState<S> = DecoderState<S> & { path: string; prefixes: readonly IndexedPrefix[] };

export function createJsonlTailSource<S>(
  locator: SessionRecordLocator,
  options: SessionRecordSourceOptions | undefined,
  adapter: JsonlTailFormat<S>,
): SessionRecordSource {
  return new JsonlTailSource(options, adapter).source(locator);
}

class JsonlTailSource<S> {
  private readonly warn: ReturnType<typeof warnOf>;
  private reader: TailReader | null = null;
  private path: string | null = null;
  private state: S;
  private index: RecordDiskIndex | null = null;
  private prefixes: IndexedPrefix[] = [];
  private prefixBytes = 0;
  private activePrefix: { index: number; reader: TailReader } | null = null;
  private primaryStart: TailResume | null = null;
  private sink: SessionRecordSourceEvents | null = null;
  private stopped = false;
  private reading = false;
  private readingDone: Promise<void> | null = null;
  private again: Promise<void> | null = null;
  private recordEvents: CodexRecordEvents | null = null;
  private failure: unknown;
  private deliveryFailure?: TailDeliveryError;
  private awaiting = false;

  constructor(private readonly options: SessionRecordSourceOptions | undefined, private readonly adapter: JsonlTailFormat<S>) {
    this.warn = warnOf(options);
    this.state = adapter.initial();
  }

  source(locator: SessionRecordLocator): SessionRecordSource {
    const { adapter } = this;
    const source: SessionRecordSource = {
      locator,
      start: (events, resume) => this.whole(() => this.startWithRecordEvents(source, events, resume)),
      catchUp: () => this.catchUp(source),
      startingAt: (position, at) => this.startingAt(position, at),
      replayRange: (range, events) => this.whole(() => this.replayRange(range, events)),
      ...(adapter.awaitsRecord ? { awaiting: () => this.awaiting } : {}),
      recordPath: () => adapter.resolve().catch(() => null),
      checkAt: async position => {
        const found = await adapter.resolve().catch(() => null);
        return found ? jsonlCheckAt(found, position) : null;
      },
      ...(adapter.childIds ? { childIdsAt: at => this.index ? adapter.childIds!(this.index, (at as DecoderState<S>).revision) : [] } : {}),
      async stamp() {
        const found = await adapter.resolve().catch(() => null);
        if (!found) return null;
        const info = await stat(found);
        return `${found}:${info.ino}:${info.size}:${info.mtimeMs}`;
      },
      resumePoint: budget => this.resumePoint(budget),
      stop: () => this.stop(),
    };
    return source;
  }

  private resetDecoder(keepForks = false): void {
    this.state = this.adapter.initial();
    this.index?.reset(keepForks);
    this.prefixes = [];
    this.prefixBytes = 0;
    this.primaryStart = null;
  }

  private openIndex(generation?: string): void {
    this.index?.close();
    this.index = null;
    if (!this.adapter.node) return;
    const { indexFile, indexWorkDir, decoderPins } = this.options ?? {};
    this.index = new RecordDiskIndex(indexFile, generation, indexWorkDir, decoderPins);
  }

  private createReader(path: string, events: SessionRecordSourceEvents): TailReader {
    return new TailReader(path, pollInterval(this.options), {
      onLines: this.emit,
      onError: this.deliveryFailed,
      onRestart: reason => {
        this.resetDecoder();
        events.onReset(reason);
      },
    }, this.warn, this.options?.fill, this.options?.applyBlock);
  }

  private async replayRange({ from, through, maxBytes }: SessionRecordReplay, events: SessionRecordSourceEvents): Promise<void> {
    const data = through.data as ResumeData<S> | undefined;
    const state = from.state as DecoderState<S> | undefined;
    if (data?.version !== this.adapter.resumeVersion || !data.tail || !state || data.path.endsWith('.zst')) {
      throw new Error('Display segment has no bounded JSONL replay range');
    }
    const path = await this.adapter.resolve();
    if (!await usableTail(path, data.tail) || !await this.restore(path, { ...through, data: { ...data, state } })) {
      throw new Error('The JSONL record no longer matches the display repair range');
    }
    this.path = path;
    this.sink = events;
    const files = this.replayFiles(data);
    for (const span of boundedReplaySpans(files, from.file ?? path, from.position, maxBytes)) {
      const primary = span.path === path;
      const reader = this.reader = new TailReader(span.path, 0, { onLines: () => {}, onRestart: () => {} },
        this.warn, primary && this.options?.fill);
      try {
        await reader.readPrefix(span.end, (lines, offsets) => this.emit(lines, offsets, span.path, primary),
          { startByteOffset: span.start, expectedInode: span.ino });
      } finally { reader.stop(); }
      if ((await stat(span.path)).ino !== span.ino || this.index?.fresh) {
        throw new Error('The JSONL record changed while replaying a display segment');
      }
    }
  }

  private replayFiles(data: ResumeData<S>): NativeReplayFile[] {
    const terminal = data.prefix;
    const files = this.prefixes.slice(0, terminal ? terminal.index + 1 : undefined)
      .map(({ path, ino, endByteOffset }, index) => ({ path, ino, end: index === terminal?.index ? terminal.offset : endByteOffset }));
    if (!terminal) files.push({ path: data.path, ino: data.tail.ino, end: data.tail.lineOffset });
    return files;
  }

  private async startRead(events: SessionRecordSourceEvents, resume?: SessionRecordResume, keepForks = false): Promise<void> {
    this.sink = events;
    const found = await this.adapter.resolve();
    if (this.stopped) return;
    this.path = found;
    const reader = this.reader = this.createReader(found, events);
    if (!keepForks && this.options?.readMode !== 'snapshot' && resume && await this.restore(found, resume)) {
      if (this.stopped) return;
      const data = resume.data as ResumeData<S>;
      if (data.prefix) await this.streamPrefixes(this.emit, data.prefix);
      if (this.stopped) return;
      if (await reader.resumeFrom(data.tail, this.emit)) {
        reader.start();
        return;
      }
    }
    if (this.stopped) return;
    // A failed resume must invalidate downstream state before any rows of the new history are emitted.
    if (resume) events.onReset('source_replaced');
    if (!keepForks) this.openIndex();
    this.resetDecoder(keepForks);
    await this.discoverPrefixes(found);
    await this.streamPrefixes(this.emit);
    if (this.stopped) return;
    const mode = this.options?.readMode ?? 'live';
    await reader.readInitial(mode, this.emit);
    if (mode === 'live') reader.start();
  }

  private async restore(found: string, resume: SessionRecordResume): Promise<boolean> {
    const data = resume.data as ResumeData<S> | undefined;
    if (data?.version !== this.adapter.resumeVersion || data.path !== found || !data.state || !data.tail) return false;
    if (!this.adapter.node) {
      if (data.prefix) return false;
      this.state = structuredClone(data.state.format);
      this.prefixBytes = data.prefixBytes ?? 0;
      return true;
    }
    if (!Number.isSafeInteger(data.state.revision) || data.state.revision < 0) return false;
    if (this.options?.indexFile) return this.restoreIndex(data);
    if (data.prefix || !await usableTail(found, data.tail)) return false;
    if (this.stopped) return false;
    // Callers without a display directory can still resume existing live projections. Rebuild only their decoder facts.
    this.openIndex();
    await this.replayDecoder(found, data.tail.lineOffset);
    return this.index?.leaf === data.state.leaf && this.index?.revision === data.state.revision;
  }

  private async restoreIndex(data: ResumeData<S>): Promise<boolean> {
    if (!data.generation) {
      if (this.options?.repairIndex) return false;
      throw sourceIndexUnavailable();
    }
    try {
      this.openIndex(data.generation);
      const saved = this.index!.state<{ state: IndexState<S> }>().state;
      if (saved.path !== data.path) return false;
      if (data.prefix && (!validPrefixCursor(data.prefix, saved.prefixes) || data.tail.lineOffset !== 0
        || !await usableTail(data.path, data.tail))) return false;
      for (const prefix of saved.prefixes) {
        const info = await stat(prefix.path);
        if (info.ino !== prefix.ino || info.size !== prefix.size || info.mtimeMs !== prefix.mtimeMs) return false;
      }
      if (this.stopped) return false;
      if (data.state.revision > saved.revision) return false;
      const index = this.index!;
      index.leaf = data.state.leaf;
      index.revision = saved.revision;
      index.rewind(data.state.revision);
      this.state = structuredClone(data.state.format);
      this.prefixes = [...saved.prefixes];
      this.prefixBytes = data.prefix ? prefixBytesBefore(this.prefixes, data.prefix.index) : data.prefixBytes ?? 0;
      this.primaryStart = data.prefix ? data.tail : null;
      return true;
    } catch {
      if (this.options?.repairIndex) return false;
      throw sourceIndexUnavailable();
    }
  }

  private readonly deliveryFailed = (error: TailDeliveryError): void => {
    this.deliveryFailure = error;
    this.recordEvents?.stop();
    this.sink?.onError?.(error);
  };

  private assertCheckpointable(): void {
    if (this.deliveryFailure) throw this.deliveryFailure;
  }

  private readonly failed = (error: unknown) => {
    if (this.deliveryFailure) return;
    this.failure = error;
    this.recordEvents?.stop();
    this.reader?.stop();
    this.sink?.onError?.(error);
  };

  private decode(record: Record<string, unknown>): RecordEntry[] | null {
    const index = this.index;
    index?.visit('');
    const node = index ? this.adapter.node?.(record, this.state, index) : null;
    if (index && node && !index.keep(node)) return [];
    const entries = this.adapter.decode(record, this.state, this.index);
    return node && entries ? markTurn(entries, node) : entries;
  }

  private snapshotState(): DecoderState<S> {
    return {
      format: this.adapter.snapshot ? this.adapter.snapshot(this.state) : structuredClone(this.state),
      leaf: this.index?.leaf ?? null,
      revision: this.index?.revision ?? 0,
    };
  }

  private readonly decodeNoting = (record: Record<string, unknown>) => {
    const before = this.snapshotState();
    const entries = this.decode(record);
    for (const entry of entries ?? []) entry.state = before;
    return entries;
  };

  private readonly emit = async (lines: string[], offsets: number[], file = this.path, seekable = true) => {
    if (this.stopped || !this.sink) return;
    const events = this.sink;
    const batches: RecordEntry[][] = [];
    emitJsonLines(lines, this.adapter.name, this.warn, entries => batches.push(entries),
      this.options?.fill ? this.decodeNoting : record => this.decode(record),
      file ? (entries, index) => {
        locateImages(entries, lines[index], offsets[index], file);
        if (seekable && this.adapter.locatesOutputs) locateToolOutputs(entries, lines[index], offsets[index], file);
        if (!seekable && this.options?.fill) for (const entry of entries) entry.filePosition = { file, offset: offsets[index] };
      } : undefined,
      seekable ? offsets : undefined);
    for (const batch of batches) await events.onEntries(batch);
    if (batches.length) await events.onCheckpoint?.();
    if (!this.reading && this.index?.fresh) {
      this.again = this.whole(() => this.readAgain(events)).catch((error: unknown) => {
        if (this.adapter.watch) this.failed(error);
        else this.warn('重读失败', { path: this.path, error: (error as Error).message });
      });
    }
  };

  private async whole(read: () => Promise<void>) {
    this.reading = true;
    try { await (this.readingDone = read()); }
    finally { this.reading = false; this.readingDone = null; }
  }

  /** Re-read after learning a fork; the disk index keeps fork edges but rebuilds the active decoder state. */
  private async readAgain(events: SessionRecordSourceEvents) {
    while (this.index?.fresh && !this.stopped) {
      this.reader?.stop();
      events.onReset('source_replaced');
      await this.startRead(events, undefined, true);
    }
  }

  private async readPrefix(prefix: Prefix, emit: typeof this.emit, cursor?: PrefixCursor): Promise<void> {
    const reader = new TailReader(prefix.path, 0, { onLines: () => {}, onRestart: () => {}, onError: this.deliveryFailed },
      this.warn, false, this.options?.applyBlock);
    if (cursor) this.activePrefix = { index: cursor.index, reader };
    try {
      const start = cursor?.offset;
      await reader.readPrefix(prefix.endByteOffset, (lines, offsets) => emit(lines, offsets, prefix.path, false),
        start ? { startByteOffset: start } : undefined);
    } finally {
      this.activePrefix = null;
      reader.stop();
    }
  }

  private async discoverPrefixes(found: string): Promise<void> {
    const prefixes = await this.adapter.prefixes?.(found) ?? [];
    if (!prefixes.length || this.stopped) return;
    const { ino, size, mtimeMs } = await stat(found);
    this.primaryStart = { ino, size, mtimeMs, lineOffset: 0 };
    for (const prefix of prefixes) {
      const info = await stat(prefix.path);
      this.prefixes.push({ ...prefix, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs });
    }
  }

  private async streamPrefixes(emit: typeof this.emit, start: PrefixCursor = { index: 0, offset: 0 }): Promise<void> {
    for (let index = start.index; index < this.prefixes.length && !this.stopped; index++) {
      const prefix = this.prefixes[index];
      // Filled pictures in another file stay inline: their byte locator would point into the wrong file.
      await this.readPrefix(prefix, emit, { index, offset: index === start.index ? start.offset : 0 });
      if (!this.stopped) this.prefixBytes += prefix.endByteOffset;
    }
  }

  private async replayDecoder(path: string, endByteOffset: number): Promise<void> {
    const decode: typeof this.emit = async lines => {
      if (this.stopped) return;
      emitJsonLines(lines, this.adapter.name, this.warn, () => {}, record => this.decode(record));
    };
    do {
      this.resetDecoder(true);
      await this.discoverPrefixes(path);
      await this.streamPrefixes(decode);
      if (this.stopped) return;
      await this.readPrefix({ path, endByteOffset }, decode);
    } while (this.index?.fresh && !this.stopped);
  }

  private async startWithRecordEvents(source: SessionRecordSource, events: SessionRecordSourceEvents, resume?: SessionRecordResume) {
    this.assertCheckpointable();
    this.recordEvents?.stop();
    this.recordEvents = this.options?.readMode === 'snapshot' ? null : this.adapter.watch?.(this.failed) ?? null;
    try {
      await this.recordEvents?.ready();
      try {
        await this.startRead(events, resume);
        this.awaiting = false;
      } catch (error) {
        this.waitForRecordAfterError(error, resume);
      }
      if (this.stopped) return;
      if (this.recordEvents && this.path) {
        await this.recordEvents.includeFile(this.path);
        // A legacy file may be outside the UUID/date hints. Close the subscription gap after readiness.
        await this.reader?.catchUp();
      }
      await this.readAgain(events);
      if (this.failure !== undefined) throw this.failure;
      this.recordEvents?.activate(locateAgain => this.consumeRecordEvent(source, locateAgain));
    } catch (error) {
      this.recordEvents?.stop();
      this.reader?.stop();
      this.index?.close();
      this.index = null;
      throw error;
    }
  }

  private waitForRecordAfterError(error: unknown, resume: SessionRecordResume | undefined) {
    if (!this.adapter.awaitsRecord || !this.recordEvents || resume || !(error instanceof SessionRecordNotWrittenError)) throw error;
    this.reader?.stop();
    this.reader = null;
    this.path = null;
    this.index?.close();
    this.index = null;
    this.awaiting = true;
  }

  private async consumeRecordEvent(source: SessionRecordSource, locateAgain: boolean) {
    if (locateAgain) await source.catchUp?.();
    else { await this.reader?.catchUp(); await this.again; }
  }

  private async catchUp(source: SessionRecordSource): Promise<void> {
    while (this.reading) await this.readingDone;
    this.assertCheckpointable();
    if (this.options?.readMode === 'snapshot') return;
    if (this.adapter.continuesElsewhere && this.sink && (this.path || this.awaiting)) {
      const events = this.sink;
      const found = await this.adapter.resolve().catch(() => null);
      this.assertCheckpointable();
      if (this.reading) return this.catchUp(source);
      if (found && found !== this.path && !this.stopped) {
        this.reader?.stop();
        if (this.path) events.onReset('source_replaced');
        await source.start(events);
        return;
      }
    }
    await this.reader?.catchUp();
    await this.again;
    this.assertCheckpointable();
  }

  private async startingAt(position: number, at?: unknown) {
    const found = position > 0 ? await this.adapter.resolve().catch(() => null) : null;
    if (!found || found.endsWith('.zst')) return null;
    const info = await stat(found);
    const tail: TailResume = { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset: position };
    const state = (at as DecoderState<S> | undefined) ?? this.snapshotState();
    return this.makeResume(found, tail, state, this.saveIndex(found), this.prefixBytes);
  }

  private saveIndex(path: string): string | undefined {
    return this.index?.save({ ...this.snapshotState(), path, prefixes: this.prefixes } satisfies IndexState<S>);
  }

  private makeResume(path: string, tail: TailResume, state: DecoderState<S>, generation: string | undefined,
    prefixBytes: number, prefix?: PrefixCursor): SessionRecordResume {
    const data: ResumeData<S> = { version: this.adapter.resumeVersion, path, tail, state, generation, prefixBytes, prefix };
    const prefixPart = prefix ? `:${prefix.index}:${prefix.offset}` : '';
    return { data, fingerprint: `${this.adapter.name}:${path}:${tail.ino}:${tail.size}:${tail.mtimeMs}:${generation ?? ''}${prefixPart}` };
  }

  private prefixResume(path: string, budget?: RecordArchiveBudget): SessionRecordResume | null {
    const { activePrefix, primaryStart, prefixBytes } = this;
    if (!activePrefix || !primaryStart || !this.options?.indexFile) return null;
    const prefix = { index: activePrefix.index, offset: activePrefix.reader.consumedBytes };
    if (budget && (budget.remainingBytes -= prefixBytes + prefix.offset) < 0) return null;
    const state = this.snapshotState();
    const generation = this.saveIndex(path);
    return generation ? this.makeResume(path, primaryStart, state, generation, prefixBytes, prefix) : null;
  }

  private async resumePoint(budget?: RecordArchiveBudget): Promise<SessionRecordResume | null> {
    this.assertCheckpointable();
    const { reader, path, prefixBytes } = this;
    if (!reader || !path || this.options?.readMode === 'snapshot') return null;
    if (this.activePrefix) return this.prefixResume(path, budget);
    const consumed = reader.consumedBytes + prefixBytes;
    if (budget && (budget.remainingBytes -= consumed) < 0) return null;
    // The sink and source cursor describe the same fully delivered block, even if the caller disposes during stat.
    const pending = reader.resumePoint();
    const state = this.snapshotState();
    const generation = this.saveIndex(path);
    const tail = await pending;
    this.assertCheckpointable();
    if (!tail) return null;
    if (budget && (budget.remainingBytes -= Math.max(0, tail.lineOffset + prefixBytes - consumed)) < 0) return null;
    return this.makeResume(path, tail, state, generation, prefixBytes);
  }

  private stop() {
    this.stopped = true;
    this.recordEvents?.stop();
    this.reader?.stop();
    this.activePrefix?.reader.stop();
    this.reader = null;
    this.sink = null;
    this.index?.close();
    this.index = null;
  }
}

function prefixBytesBefore(prefixes: readonly IndexedPrefix[], before: number): number {
  let bytes = 0;
  for (let i = 0; i < before; i++) bytes += prefixes[i].endByteOffset;
  return bytes;
}

function validPrefixCursor(cursor: PrefixCursor, prefixes: readonly IndexedPrefix[]): boolean {
  return Number.isSafeInteger(cursor.index) && cursor.index >= 0 && cursor.index < prefixes.length
    && Number.isSafeInteger(cursor.offset) && cursor.offset >= 0 && cursor.offset <= prefixes[cursor.index].endByteOffset;
}

async function usableTail(path: string, resume: TailResume): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return !!info && info.ino === resume.ino && info.size >= resume.size && info.mtimeMs >= resume.mtimeMs
    && resume.lineOffset <= info.size;
}
