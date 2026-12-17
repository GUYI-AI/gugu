import type {
  RecordEntry,
  RecordImageRef,
  RecordLine,
  SessionRecordLocator,
  SessionRecordResume,
  SessionRecordSource,
  SessionRecordSourceEvents
} from '../contract';
import { locateImages } from './record-images';
import { initialTree, keepNode, markTurn, type RecordNode, type TreeState } from './record-tree';
import { emitJsonLines, pollInterval, SessionRecordNotWrittenError, warnOf, type SessionRecordSourceOptions } from './shared';
import { TailReader, type TailResume } from './tail-reader';
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { CodexRecordEvents } from './codex-record-events';
import type { TranscriptTurn } from '../../acp/models/turns/turn';

/**
 * 一份只追加的 JSONL 文件的尾读源(codex、copilot):找到文件 → 整份读或接着续读点读 → 尾读。
 *
 * 各家只给:找文件、一条记录怎么解，以及(可选)随读随记、跟着续读点一起存的一份状态
 * (codex 的序号:它的条目 key 由「从头数到这里」派生)。
 */
type JsonlTailFormat<S> = {
  /** 写进告警和 fingerprint 里的那一家。 */
  name: string;
  /** 续读点里这份数据的版本。形状或读法变了就升，老存档一律作废重读。 */
  resumeVersion: number;
  resolve(): Promise<string>;
  /** Native event owner for formats that must never start TailReader's polling driver. */
  watch?(failed: (error: unknown) => void): CodexRecordEvents;
  /**
   * The record can go on in another file (a Codex revert writes a new segment): catching up looks for it again, and a
   * record found elsewhere is read anew from there.
   */
  continuesElsewhere?: true;
  /**
   * A live read of a record its agent has not written yet (`resolve` or a prefix read throws
   * `SessionRecordNotWrittenError`) starts with no entries and reads the record once catching up finds it.
   */
  awaitsRecord?: true;
  /** Immutable ancestors, each cut at its child's file-local byte boundary; only the resolved file is tail-followed. */
  prefixes?(path: string): Promise<ReadonlyArray<{ path: string; endByteOffset: number }>>;
  /** 从头读时的状态。文件被换掉、整份重读时回到它。 */
  initial(): S;
  /** 一条记录 → 条目;回 null = 坏行。`state` 可以就地改。 */
  decode(record: Record<string, unknown>, state: S): RecordEntry[] | null;
  /**
   * What a record is on the conversation tree (`record-tree.ts`), or null for a line that is not on it. Called before
   * `decode`, on every line; a line on an abandoned branch is then not decoded at all.
   */
  node?(record: Record<string, unknown>, state: S): RecordNode | null;
  /**
   * Its lines are whole committed turns, decoded without state: each such entry says where its line is
   * (`RecordEntry.line`), and the source reads it back (`readCommitted`), so a reader need not hold the turn.
   */
  committedLines?: true;
};

/** The format's own state and the tree's, read and resumed together. */
type Tracked<S> = { format: S; tree: TreeState };

type ResumeData<S> = { version: number; path: string; tail: TailResume; state: Tracked<S>; prefixBytes?: number };

/** `mark`: what the bytes just before `lineOffset` were (`markAt`). A journal rewritten under the point fails it. */
type JournalPoint = { version: number; file: string; lineOffset: number; mark: string };

/** How many bytes before a journal point its mark covers. */
const MARK_BYTES = 4096;

/**
 * The mark of the bytes before `offset` in the file at `path` (@@@journal-mark): null when the file is gone, shorter,
 * or (with `ino`) not the file read. The journal is moved by copy, so its point cannot carry a file identity; its own
 * content says whether it is still the journal the point was taken in.
 */
async function markAt(path: string, offset: number, ino: number | null): Promise<string | null> {
  const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if ((ino !== null && info.ino !== ino) || info.size < offset) return null;
    const from = Math.max(0, offset - MARK_BYTES);
    const bytes = Buffer.alloc(offset - from);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
    if (bytesRead !== bytes.length) return null;
    return createHash('sha256').update(bytes).digest('base64url');
  } finally { await handle.close(); }
}

function statIfPresent(path: string) {
  return stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

export function createJsonlTailSource<S>(
  locator: SessionRecordLocator,
  options: SessionRecordSourceOptions | undefined,
  adapter: JsonlTailFormat<S>
): SessionRecordSource {
  return new JsonlTailSource(options, adapter).source(locator);
}

type TrackedFormat<S> = ReturnType<typeof tracked<S>>;

function createJsonlReadState<S>(
  format: TrackedFormat<S>,
  options: SessionRecordSourceOptions | undefined,
  warn: ReturnType<typeof warnOf>,
  emit: (lines: string[], offsets: number[], file?: string | null) => void,
  streamPrefixes: (path: string) => Promise<void>,
) {
  let reader: TailReader | null = null;
  let path: string | null = null;
  let state = format.initial();
  let sink: SessionRecordSourceEvents | null = null;
  let stopped = false;
  let prefixBytes = 0;
  const record: Pick<SessionRecordSource, 'start'> & {
    reader: TailReader | null;
    path: string | null;
    state: Tracked<S>;
    sink: SessionRecordSourceEvents | null;
    stopped: boolean;
    prefixBytes: number;
  } = {
    async start(events, resume) {
      sink = events;
      const found = await format.resolve();
      if (stopped) return; // 找文件的工夫里已经被拆了
      path = found;
      // @@@stopped-mid-start - `stop` drops `reader` while this start waits on a read: the start ends there instead of
      // reading on through it (each `stopped` check below).
      reader = new TailReader(
        found,
        pollInterval(options),
        {
          onLines: emit,
          onRestart: (reason) => {
            state = format.initial();
            events.onReset(reason);
          }
        },
        warn
      );
      if (options?.readMode === 'snapshot') {
        if (resume) events.onReset('source_replaced');
        state = format.initial();
        if (format.prefixes) await streamPrefixes(found);
        if (stopped) return;
        await reader.readSnapshot(emit);
        return;
      }
      const data = resume?.data as ResumeData<S> | undefined;
      const canResume = data?.version === format.resumeVersion && data.path === found;
      // 状态必须在 `resumeFrom` **之前**装回去:它当场就把「存档之后、重开之前」写进来的行读出来解码。
      // 先读后装 ⇒ 那一段按初始状态编号，键与存档里前几轮撞车，被上层去重表当成重复整条丢掉(#6357)。
      state = canResume ? structuredClone(data!.state) : format.initial();
      prefixBytes = canResume ? data!.prefixBytes ?? 0 : 0;
      const resumed = canResume ? await reader.resumeFrom(data!.tail, emit) : false;
      if (stopped) return;
      if (!resumed) {
        // 要过存档、却没能续上 ⇒ 必须显式作废上层那份状态:不说的话整份重读会被旧去重表全部吃掉，
        // 留下一份过期且不再更新的历史。
        if (resume) events.onReset('source_replaced');
        state = format.initial();
        if (format.prefixes) await streamPrefixes(found);
        if (stopped) return;
        await reader.readFromStart(emit);
        if (stopped) return;
      }
      reader.start();
    },
    get reader() { return reader; },
    set reader(value: TailReader | null) { reader = value; },
    get path() { return path; },
    set path(value: string | null) { path = value; },
    get state() { return state; },
    set state(value: Tracked<S>) { state = value; },
    get sink() { return sink; },
    set sink(value: SessionRecordSourceEvents | null) { sink = value; },
    get stopped() { return stopped; },
    set stopped(value: boolean) { stopped = value; },
    get prefixBytes() { return prefixBytes; },
    set prefixBytes(value: number) { prefixBytes = value; },
  };
  return record;
}

class JsonlTailSource<S> {
  private readonly warn: ReturnType<typeof warnOf>;
  private readonly format: TrackedFormat<S>;
  private readonly record: ReturnType<typeof createJsonlReadState<S>>;
  /** What a read again starts from: `format.initial()` gives it while that read runs. */
  private seed: Tracked<S> | null = null;
  /** A read from `start` is running: a fork it finds is read again once it ends (`readAgain`). */
  private reading = false;
  /** The whole read, including a replacement that another catch-up started. */
  private readingDone: Promise<void> | null = null;
  /** A read again that a tailed fork started; `catchUp` waits for it. */
  private again: Promise<void> | null = null;
  private recordEvents: CodexRecordEvents | null = null;
  private failure: unknown;
  /** The record is not written yet (`awaitsRecord`): catching up looks for it. */
  private awaiting = false;
  private startupChecks: ReturnType<typeof setTimeout>[] = [];

  private clearStartupChecks() {
    for (const check of this.startupChecks) clearTimeout(check);
    this.startupChecks = [];
  }

  constructor(private readonly options: SessionRecordSourceOptions | undefined, private readonly adapter: JsonlTailFormat<S>) {
    this.warn = warnOf(options);
    this.format = tracked(adapter, () => this.seed);
    this.record = createJsonlReadState(this.format, options, this.warn, this.emit, (found) => this.streamPrefixes(found));
  }

  source(locator: SessionRecordLocator): SessionRecordSource {
    const { adapter, format } = this;
    const source: SessionRecordSource = {
      locator,
      start: (events, resume) => this.whole(() => this.startWithRecordEvents(source, events, resume)),
      catchUp: () => this.catchUp(source),
      ...(adapter.awaitsRecord ? { awaiting: () => this.awaiting } : {}),
      recordPath: () => format.resolve().catch(() => null),
      ...(adapter.committedLines ? { readCommitted: (line: RecordLine) => this.readCommitted(line) } : {}),
      async stamp() {
        const found = await format.resolve().catch(() => null);
        if (!found) return null;
        const info = await statIfPresent(found);
        if (!info) return null;
        return `${found}:${info.ino}:${info.size}:${info.mtimeMs}`;
      },
      resumePoint: () => this.resumePoint(),
      stop: () => this.stop(),
    };
    return source;
  }

  private readonly failed = (error: unknown) => {
    this.clearStartupChecks();
    this.failure = error;
    this.recordEvents?.stop();
    this.record.reader?.stop();
    this.record.sink?.onError?.(error);
  };

  private readonly emit = (lines: string[], offsets: number[], file = this.record.path) => {
    if (this.record.stopped || !this.record.sink) return;
    const { format, warn } = this;
    const events = this.record.sink;
    const committedLines = this.adapter.committedLines;
    emitJsonLines(lines, format.name, warn, (entries, size) => events.onEntries(entries, size), (record) => format.decode(record, this.record.state),
      file ? (entries, index) => {
        locateImages(entries, lines[index], offsets[index], file);
        if (!committedLines) return;
        const line = { path: file, start: offsets[index]!, bytes: Buffer.byteLength(lines[index]!, 'utf8') };
        for (const entry of entries) if (entry.committed) (entry as Extract<RecordEntry, { committed: TranscriptTurn }>).line = line;
      } : undefined);
    if (!this.reading && format.again(this.record.state)) {
      this.again = this.whole(() => this.readAgain(events)).catch((error: unknown) => {
        if (this.adapter.watch) this.failed(error);
        else warn('重读失败', { path: this.record.path, error: (error as Error).message });
      });
    }
  };

  /** The committed turn written at `line`; null when the file there no longer holds a line of this format. */
  private async readCommitted(line: RecordLine): Promise<{ key: string; committed: TranscriptTurn; imageOrigins?: readonly (RecordImageRef | null)[] } | null> {
    const file = await open(line.path, 'r').catch(() => null);
    if (!file) return null;
    try {
      const bytes = Buffer.alloc(line.bytes);
      const { bytesRead } = await file.read(bytes, 0, line.bytes, line.start);
      if (bytesRead !== line.bytes) return null;
      const text = bytes.toString('utf8');
      let record: unknown;
      try { record = JSON.parse(text); } catch { return null; }
      if (!record || typeof record !== 'object') return null;
      const entry = this.adapter.decode(record as Record<string, unknown>, this.adapter.initial())?.find((one) => one.committed);
      if (!entry?.committed) return null;
      locateImages([entry], text, line.start, line.path);
      return { key: entry.key, committed: entry.committed, ...(entry.imageOrigins ? { imageOrigins: entry.imageOrigins } : {}) };
    } finally {
      await file.close();
    }
  }

  private async whole(read: () => Promise<void>) {
    this.reading = true;
    try { await (this.readingDone = read()); }
    finally { this.reading = false; this.readingDone = null; }
  }

  /** While a read found a fork it did not know: drop what was read, and read the record again through `record.start`. */
  private async readAgain(events: SessionRecordSourceEvents) {
    for (let next = this.format.again(this.record.state); next && !this.record.stopped; next = this.format.again(this.record.state)) {
      this.record.reader?.stop();
      await events.onReset('source_replaced');
      this.seed = next;
      try { await this.record.start(events); } finally { this.seed = null; }
    }
  }

  private async streamPrefixes(found: string) {
    this.record.prefixBytes = 0;
    for (const prefix of await this.format.prefixes?.(found) ?? []) {
      if (this.record.stopped) return;
      const prefixReader = new TailReader(prefix.path, pollInterval(this.options), { onLines: () => {}, onRestart: () => {} }, this.warn);
      try { await prefixReader.readPrefix(prefix.endByteOffset, (lines, offsets) => this.emit(lines, offsets, prefix.path)); }
      finally { prefixReader.stop(); }
      this.record.prefixBytes += prefix.endByteOffset;
    }
  }

  /** Only the live reader needs local file identity. A journal rewritten since the point fails its mark. */
  private async journalResume(resume: SessionRecordResume, events: SessionRecordSourceEvents): Promise<SessionRecordResume | undefined> {
    const point = resume.data as JournalPoint | undefined;
    const path = await this.format.resolve();
    if (point?.version === this.format.resumeVersion && point.file === basename(path)) {
      const { lineOffset } = point;
      // An empty prefix always starts at zero, even before the journal is created. No saved turn is lost.
      if (lineOffset === 0) return;
      const info = await statIfPresent(path);
      if (info && Number.isSafeInteger(lineOffset) && lineOffset > 0 && lineOffset <= info.size
        && await markAt(path, lineOffset, info.ino) === point.mark) {
        const tail = { ino: info.ino, size: lineOffset, mtimeMs: info.mtimeMs, lineOffset };
        const data: ResumeData<S> = { version: point.version, path, tail, state: this.format.initial() };
        return { data, fingerprint: resume.fingerprint };
      }
    }
    if (!this.record.stopped) await events.onReset('source_replaced');
  }

  // A whole read (initial, snapshot or resume) ends first; only then is the record read again, at most once more.
  // Keep the legacy decoding/read unit unchanged: only the live Codex source owns this event barrier/driver.
  private async startWithRecordEvents(source: SessionRecordSource, events: SessionRecordSourceEvents, resume?: SessionRecordResume) {
    const { adapter, options } = this;
    this.recordEvents?.stop();
    this.recordEvents = options?.readMode === 'snapshot' ? null : adapter.watch?.(this.failed) ?? null;
    try {
      await this.recordEvents?.ready();
      if (adapter.committedLines && resume) {
        resume = await this.journalResume(resume, events);
        if (this.record.stopped) return;
      }
      try {
        await this.record.start(events, resume);
        this.clearStartupChecks();
        this.awaiting = false;
      } catch (error) {
        this.waitForRecordAfterError(error, resume);
      }
      if (this.recordEvents && this.record.path) {
        await this.recordEvents.includeFile(this.record.path);
        // A legacy file may be outside the UUID/date hints. Close that subscription gap once, after ready.
        await this.record.reader?.catchUp();
      }
      await this.readAgain(events);
      if (this.failure !== undefined) throw this.failure;
      this.recordEvents?.activate((locateAgain) => this.consumeRecordEvent(source, locateAgain));
    } catch (error) { this.recordEvents?.stop(); this.record.reader?.stop(); throw error; }
  }

  private waitForRecordAfterError(error: unknown, resume: SessionRecordResume | undefined) {
    // A resume says the record was read before: one that is gone now is a failure, as it always was.
    if (!this.adapter.awaitsRecord || !this.recordEvents || resume || !(error instanceof SessionRecordNotWrittenError)) throw error;
    // Found with its first line still being written: nothing was read from it, so it is looked for again whole.
    this.record.reader?.stop();
    this.record.reader = null;
    this.record.path = null;
    // The first directory notification can be lost while macOS installs its watches, after the last
    // runtime update. Bound discovery to startup; reopening a partial first line must not rearm it.
    if (!this.awaiting && !this.record.stopped) {
      this.startupChecks = [250, 1_000, 4_000].map(ms =>
        setTimeout(() => this.recordEvents?.checkFirstRollout(), ms).unref());
    }
    this.awaiting = true;
  }

  private async consumeRecordEvent(source: SessionRecordSource, locateAgain: boolean) {
    if (locateAgain) await source.catchUp?.();
    else { await this.record.reader?.catchUp(); await this.again; }
  }

  private async catchUp(source: SessionRecordSource): Promise<void> {
    while (this.reading) await this.readingDone;
    if (this.options?.readMode === 'snapshot') return;
    if (this.adapter.continuesElsewhere && this.record.sink && (this.record.path || this.awaiting)) {
      const events = this.record.sink;
      const found = await this.format.resolve().catch(() => null);
      // Another catch-up may have started a whole read while this one looked: wait, then locate again.
      if (this.reading) return this.catchUp(source);
      if (found && found !== this.record.path && !this.record.stopped) {
        this.record.reader?.stop();
        // A record awaited until now gave no entries: there is nothing to replace.
        if (this.record.path) await events.onReset('source_replaced');
        await source.start(events);
        return;
      }
    }
    await this.record.reader?.catchUp();
    await this.again;
  }

  private async resumePoint() {
    const { reader, path } = this.record;
    if (!reader || !path || this.options?.readMode === 'snapshot') return null;
    const tail = await reader.resumePoint();
    if (this.adapter.committedLines) {
      // A missing journal has no file identity. Save its empty prefix once so the record can still resume.
      if (!tail && reader.consumedBytes !== 0) return null;
      const lineOffset = reader.consumedBytes;
      // No file (an empty prefix, which always resumes) has nothing to mark.
      const mark = tail ? await markAt(path, lineOffset, tail.ino) : '';
      if (mark === null) return null;
      const data: JournalPoint = { version: this.format.resumeVersion, file: basename(path), lineOffset, mark };
      return { data, fingerprint: `${this.format.name}:${data.file}:${data.lineOffset}` };
    }
    if (!tail) return null;
    const data: ResumeData<S> = { version: this.format.resumeVersion, path, tail, state: structuredClone(this.record.state), ...(this.record.prefixBytes ? { prefixBytes: this.record.prefixBytes } : {}) };
    return { data, fingerprint: `${this.format.name}:${path}:${tail.ino}:${tail.size}:${tail.mtimeMs}` } satisfies SessionRecordResume;
  }

  private stop() {
    this.clearStartupChecks();
    this.record.stopped = true;
    this.recordEvents?.stop();
    this.record.reader?.stop();
    this.record.reader = null;
    this.record.sink = null;
  }
}

/** The adapter with the tree in front of it: a line on an abandoned branch makes no entries. */
function tracked<S>(adapter: JsonlTailFormat<S>, seed: () => Tracked<S> | null) {
  const { node } = adapter;
  return {
    name: adapter.name,
    resumeVersion: adapter.resumeVersion,
    resolve: () => adapter.resolve(),
    ...(adapter.prefixes ? { prefixes: adapter.prefixes.bind(adapter) } : {}),
    initial: (): Tracked<S> => structuredClone(seed()) ?? { format: adapter.initial(), tree: initialTree() },
    decode(record: Record<string, unknown>, state: Tracked<S>): RecordEntry[] | null {
      const line = node?.(record, state.format) ?? null;
      if (line && !keepNode(state.tree, line)) return [];
      const entries = adapter.decode(record, state.format);
      return line && entries ? markTurn(entries, line) : entries;
    },
    /** A read found a fork it did not know: the state to read again from, knowing every fork found so far. */
    again: (state: Tracked<S>): Tracked<S> | null =>
      state.tree.fresh ? { format: adapter.initial(), tree: initialTree(state.tree.forks) } : null,
  };
}
