import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readFirstLines } from '@gugu/core/local/agent/transcriptInventory';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';

import { claudeFilePatch } from '../../acp/transport/claude-file-patch';
import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import { claudeCompactAnchor, claudeCompactCommand, claudeCompactSummary, readClaudeRecord, type ClaudeRecordItem } from '@gugu/core/local/agent/transcriptSources/claudeCode';

import {
  type RecordEntry,
  type RecordArchiveBudget,
  type RecordLineageNode,
  type SessionRecordLocator,
  type SessionRecordReplay,
  type SessionRecordResume,
  type SessionRecordSource,
  type SessionRecordSourceEvents,
} from '../contract';
import { findUnder, isFile } from './find-file';
import { jsonlCheckAt, locateImages } from './record-images';
import { locateToolOutputs } from './tool-outputs';
import {
  SessionRecordNotFoundError,
  SessionRecordForkDivergedError,
  asRecord,
  boundaryEntry,
  emitJsonLines,
  parseJson,
  parseTimestamp,
  pollInterval,
  warnOf,
  type RecordSourceWarn,
  type SessionRecordSourceOptions,
  toolCallResult,
  toolCallStart,
  toolKindTable
} from './shared';
import { TailReader, type TailDeliveryError, type TailResume } from './tail-reader';
import { claudeLine } from './claude-branches';
import { hasEvent, markTurn, type RecordNode } from './record-tree';
import { boundedReplaySpans, type NativeReplayFile } from './replay-range';
import { RecordDiskIndex, sourceIndexUnavailable } from './record-disk-index';
import { withSubagentSources } from './subagent-sources';


/** 续读点里那份 claude 自己的数据。形状或读法变了就升版本号,老存档一律作废重读。8: 读出压缩和 `/compact` 那一轮。9: 压缩的摘要和被拒的 `/compact`（`withCompaction`）。11: 原子持久化 decoder generation，正常续读不重扫前缀。 */
const CLAUDE_RESUME_VERSION = 11;
type Launch = { name: string; input: unknown };
type ConsumedFile = [path: string, bytes: number, signature?: string];
type ClaudeCheckpoint = ClaudeFillState & { consumedFiles?: ConsumedFile[] };
type ClaudeResumeData = {
  version: number;
  generation?: string;
  state?: ClaudeFillState;
  primaryPath: string;
  tailPath: string;
  tail: TailResume;
  /** Older and unindexed cursors keep their prefix here. Indexed displays keep it in the generation. */
  consumedFiles?: ConsumedFile[];
};

/** 分叉扫描的候选上限。超了就报出去 —— ❌ 不许静默截断后当作"没有分叉"。 */
const FORK_CANDIDATE_LIMIT = 128;

/** 分叉链最长跳数。真实场景 1-2 跳；给上限是为了让"记录互相引用成环"不会变成死循环。 */
const FORK_MAX_HOPS = 8;

/** 首条消息之前只有几行元数据；读到这么多行还没见到消息就当它不是续写。 */
const HEAD_SCAN_MAX_LINES = 50;

export function createClaudeJsonlSource(
  locator: SessionRecordLocator,
  options?: SessionRecordSourceOptions,
  nativeChild = false,
): SessionRecordSource {
  const root = new ClaudeJsonlSource(locator, options, nativeChild);
  return withSubagentSources(
    root,
    // A child's pictures are in its own file: a place kept for them would point into the root record.
    (id) => {
      const roots = root.childRoot(id);
      if (!roots) throw new Error(`Native child ${id} has no recorded launch`);
      return createClaudeJsonlSource({ ...locator, providerSessionId: id, roots }, options && { ...options, fill: undefined, ...(options.indexFile ? { tailDriver: 'external' as const } : {}), indexFile: options.indexFile && `${options.indexFile}-${createHash('sha256').update(id).digest('hex').slice(0, 16)}` }, true);
    },
    () => createClaudeJsonlSource(locator, options, nativeChild),
    options,
  );
}

/** The decoder state a fill read notes before each line (`RecordEntry.state`) and a fill from there restores. */
type ClaudeFillState = { revision: number; leaf: string | null; lastUuid: string | null; compaction: RecordEntry | null;
  lineageValid: boolean; inherited: number; ownIncrement: boolean };

class ClaudeJsonlSource implements SessionRecordSource {
  private readonly warn: RecordSourceWarn;
  /** See `withCompaction`. */
  private compaction: RecordEntry | null = null;
  private index: RecordDiskIndex | null = null;
  private events: SessionRecordSourceEvents | null = null;
  private reader: TailReader | null = null;
  private again: Promise<void> | null = null;
  private deliveryFailure?: TailDeliveryError;
  private preparing = true;
  private treeOnly = false;
  private opening = true;
  private preindexedThrough = 0;
  /** 定位出来的那份主文件（分叉链的头）。续读点靠它判「还是不是同一条会话」。 */
  private primaryPath: string | null = null;
  /** 链条当前的末端记录。分叉串联只认它，所以要显式跟着走，❌ 别指望从 Set 里"最后一个"捞。 */
  private lastUuid: string | null = null;
  // Verified on Claude 2.1.266: a continuation starts at the first turn or the latest compact boundary.
  /** Continuations copy from the first message or a compact boundary, whose UUID anchors the new file. */
  private stopped = false;
  private lineageValid = true;
  private inherited = 0;
  private ownIncrement = false;
  private consumedFiles = new Map<string, number>();
  private checkpointFilesKey?: string;

  private rememberConsumed(path: string, bytes: number): void {
    this.consumedFiles.set(path, bytes);
  }

  constructor(
    readonly locator: SessionRecordLocator,
    private readonly options?: SessionRecordSourceOptions,
    private readonly nativeChild = false,
  ) {
    this.warn = warnOf(options);
  }

  async replayRange(range: SessionRecordReplay, events: SessionRecordSourceEvents): Promise<void> {
    const through = range.through.data as ClaudeResumeData | undefined;
    const from = range.from.state as ClaudeFillState | undefined;
    if (through?.version !== CLAUDE_RESUME_VERSION || !through.generation || !from
      || !Number.isSafeInteger(from.revision) || from.revision < 0) {
      throw new Error('Display segment has no bounded Claude replay range');
    }
    const path = await resolveSessionFile(this.locator, this.nativeChild);
    if (path !== through.primaryPath) throw new Error('The Claude record no longer matches the display repair range');
    this.index = new RecordDiskIndex(this.options?.indexFile, through.generation, this.options?.indexWorkDir, this.options?.decoderPins);
    const saved = this.index.state<{ state: ClaudeCheckpoint }>().state;
    if (from.revision > saved.revision) throw new Error('The display repair starts after its decoder checkpoint');
    const files = await claudeReplayFiles(through, saved);
    const spans = boundedReplaySpans(files, range.from.file ?? path, range.from.position, range.maxBytes);
    this.index.revision = saved.revision;
    this.index.rewind(from.revision);
    this.restoreState(from);
    this.events = events;
    this.primaryPath = path;
    this.preparing = false;
    this.preindexedThrough = saved.revision;
    for (const span of spans) {
      this.openReader(span.path, events);
      await this.reader!.readPrefix(span.end, (lines, offsets) => this.emitLines(lines, offsets),
        { startByteOffset: span.start, expectedInode: span.ino });
      if ((await stat(span.path)).ino !== span.ino || this.index.fresh) {
        throw new Error('The Claude record changed while replaying a display segment');
      }
    }
  }

  async start(events: SessionRecordSourceEvents, resume?: SessionRecordResume): Promise<void> {
    this.assertCheckpointable();
    this.opening = true;
    this.preindexedThrough = 0;
    this.events = events;
    const path = await resolveSessionFile(this.locator, this.nativeChild);
    this.index?.close();
    const data = resume?.data as ClaudeResumeData | undefined;
    try { this.index = new RecordDiskIndex(this.options?.indexFile, this.options?.indexFile ? data?.generation : undefined, this.options?.indexWorkDir, this.options?.decoderPins); }
    catch { if (!this.options?.repairIndex) throw sourceIndexUnavailable(); this.index = new RecordDiskIndex(this.options.indexFile, undefined, this.options.indexWorkDir, this.options.decoderPins); }
    try {
      this.primaryPath = path;
      this.openReader(path, this.events!);
      this.preparing = true;
      const resumed = this.options?.readMode !== 'snapshot' && resume ? await this.resumeRead(path, resume) : false;
      if (this.stopped) return;
      if (!resumed || this.index!.fresh) {
        if (this.options?.indexFile && !this.options.repairIndex) throw sourceIndexUnavailable();
        // Invalidate a saved timeline before rereading so its dedupe cannot drop the replacement history.
        if (resume) events.onReset('source_replaced');
        await this.readWhole(path);
      }
      if (this.stopped) return;
      if (this.options?.readMode === 'snapshot') {
        if (!this.nativeChild && this.options.parentLineage && this.inherited === 0) throw new SessionRecordForkDivergedError();
      } else this.reader!.start();
      this.opening = false;
    } catch (error) { this.stop(); throw error; }
  }

  /** Learn the final branch first, then deliver bodies directly from their native record. */
  private async readWhole(path: string): Promise<void> {
    for (;;) {
      this.preparing = this.treeOnly = true;
      do { await this.readPass(path); } while (this.index!.fresh && !this.stopped);
      if (this.stopped) return;
      this.preparing = this.treeOnly = false;
      await this.readPass(path, [...this.consumedFiles]);
      if (!this.index!.fresh || this.stopped) return;
      this.events!.onReset('source_replaced');
    }
  }

  private async readPass(path: string, files?: Array<[string, number]>): Promise<void> {
    this.openReader(path, this.events!);
    this.preindexedThrough = files ? this.index!.revision : 0;
    this.index!.reset(true, Boolean(files));
    this.compaction = null;
    await this.fullRead(path, files);
  }

  /** A live tail met a fork: what was handed out is wrong, so read the record again knowing it. */
  private async readAgain(events: SessionRecordSourceEvents): Promise<void> {
    this.reader?.stop();
    events.onReset('source_replaced');
    await this.start(events);
  }

  private openReader(path: string, events: SessionRecordSourceEvents): void {
    this.reader?.stop();
    this.reader = new TailReader(
      path,
      pollInterval(this.options),
      {
        onLines: (lines, offsets) => this.emitLines(lines, offsets),
        onError: this.deliveryFailed,
        onRestart: (reason) => {
          // 先清去重表再转发：TailReader 在 onRestart 之后紧接着把整份文件当"新行"送进来，
          // 不清的话每一条都会撞上 seenUuids 被丢掉 —— 订阅者拿到一条空时间线。
          this.compaction = null;
          this.lastUuid = null;
          this.preindexedThrough = 0;
          this.consumedFiles.clear();
          this.index!.reset();
          events.onReset(reason);
        }
      },
      this.warn,
      this.options?.fill,
      this.options?.applyBlock
    );
  }

  private readonly deliveryFailed = (error: TailDeliveryError): void => {
    this.deliveryFailure = error;
    this.events?.onError?.(error);
  };

  private assertCheckpointable(): void {
    if (this.deliveryFailure) throw this.deliveryFailure;
  }

  /** Resume only if the saved chain tail still matches its file identity, size and mtime. */
  // A changed fork tail means history may have been rewritten. Continuing at the old offset can silently omit the middle of the record.
  private async resumeRead(path: string, resume?: SessionRecordResume): Promise<boolean> {
    const data = resume?.data as ClaudeResumeData | undefined;
    if (data?.version !== CLAUDE_RESUME_VERSION) return false;
    if (data.primaryPath !== path) return false;
    const info = await stat(data.tailPath).catch(() => null);
    if (!info || info.ino !== data.tail.ino || info.size < data.tail.size || info.mtimeMs < data.tail.mtimeMs) return false;
    const checkpoint = this.resumeFiles(path, data);
    if (!checkpoint) return false;
    const { files, saved } = checkpoint;
    if (saved) {
      this.checkpointFilesKey = saved.consumedFiles && JSON.stringify(saved.consumedFiles);
      this.restoreState(data.state ?? saved);
      this.consumedFiles = new Map(files.map(([file, bytes]) => [file, bytes]));
      if (data.state) this.index!.restoreForks();
    } else {
      if (this.options?.indexFile && !this.options.repairIndex) throw sourceIndexUnavailable();
      await this.rebuildDecoder(files);
    }
    if (this.stopped) return false;
    const tailPath = await this.chainForks(data.tailPath).catch(() => null);
    this.assertCheckpointable();
    if (tailPath !== data.tailPath) return false;
    return this.resumeSuffix(data);
  }

  private resumeFiles(path: string, data: ClaudeResumeData): { files: ConsumedFile[]; saved?: ClaudeCheckpoint } | null {
    const saved = this.index!.restored ? this.index!.state<{ state: ClaudeCheckpoint }>().state : undefined;
    // A missing generation cannot certify the bytes consumed from previous continuation files.
    if (data.generation && !saved && !data.consumedFiles) return null;
    const files = data.consumedFiles ?? saved?.consumedFiles ?? [[path, data.tail.lineOffset] as ConsumedFile];
    for (const [file, , signature] of files) {
      if (signature && file !== data.tailPath && fileSignature(file) !== signature) return null;
    }
    return { files, saved };
  }

  private async resumeSuffix(data: ClaudeResumeData): Promise<boolean> {
    this.openReader(data.tailPath, this.events!);
    const before = this.decoderState();
    this.treeOnly = true;
    const ready = await this.reader!.resumeFrom(data.tail, (lines, offsets) => this.emitLines(lines, offsets));
    this.treeOnly = false;
    if (!ready || this.stopped || this.index!.fresh) return false;
    this.preindexedThrough = this.index!.revision;
    this.index!.rewind(before.revision);
    this.restoreState(before);
    this.preparing = false;
    this.openReader(data.tailPath, this.events!);
    return this.reader!.resumeFrom(data.tail, (lines, offsets) => this.emitLines(lines, offsets));
  }

  private async rebuildDecoder(files: Array<[string, number, string?]>): Promise<void> {
    // A lost generation is repaired once on the fold worker; ordinary opens never scan this prefix.
    for (;;) {
      this.index!.reset(true);
      this.compaction = null; this.lastUuid = null;
      this.consumedFiles.clear();
      for (const [file, bytes] of files) {
        this.openReader(file, this.events!);
        await this.reader!.readPrefix(bytes, (lines, offsets) => this.emitLines(lines, offsets));
        this.rememberConsumed(file, bytes);
      }
      if (!this.index!.fresh || this.stopped) break;
    }
  }

  async resumePoint(budget?: RecordArchiveBudget): Promise<SessionRecordResume | null> {
    this.assertCheckpointable();
    if (this.options?.readMode === 'snapshot') return null;
    // 存档在拆除时取,紧接着同步 stop() 把 this.reader 置空 —— await 之后只认这一刻的 reader。
    const reader = this.reader;
    if (!reader || !this.primaryPath) return null;
    this.rememberConsumed(reader.currentPath, Math.max(this.consumedFiles.get(reader.currentPath) ?? 0, reader.consumedBytes));
    const primaryPath = this.primaryPath, tailPath = reader.currentPath;
    const files: ConsumedFile[] = [...this.consumedFiles].map(([file, bytes]) =>
      file === tailPath ? [file, reader.consumedBytes] : [file, bytes, fileSignature(file)]);
    const consumedBytes = files.reduce((total, [, bytes]) => total + bytes, 0);
    if (budget && (budget.remainingBytes -= consumedBytes) < 0) return null;
    // Capture offset, chain bounds and decoder generation before stat yields or disposal closes the index.
    const pending = reader.resumePoint();
    const key = JSON.stringify(files);
    const generation = this.index!.save({ ...this.decoderState(), consumedFiles: files }, key !== this.checkpointFilesKey);
    this.checkpointFilesKey = key;
    const tail = await pending;
    this.assertCheckpointable();
    if (!tail) return null;
    const data: ClaudeResumeData = {
      version: CLAUDE_RESUME_VERSION,
      generation,
      primaryPath,
      tailPath,
      tail,
      ...(generation ? {} : { consumedFiles: files }),
    };
    return {
      data,
      fingerprint: `claude:${primaryPath}:${tail.ino}:${tail.size}:${tail.mtimeMs}:${generation ?? ''}`
    };
  }

  async catchUp(): Promise<void> {
    this.assertCheckpointable();
    if (this.options?.readMode === 'snapshot') return;
    await this.reader?.catchUp();
    await this.again;
    this.assertCheckpointable();
  }

  /**
   * resume-tail: `position` is a place in the primary record (`RecordEntry.position`), `at` the decoder state there
   * (`ClaudeFillState`). A uuid is written once in a primary record, so a read from there needs no earlier uuids.
   */
  async startingAt(position: number, at?: unknown): Promise<SessionRecordResume | null> {
    const generation = this.index!.save(this.decoderState());
    const path = position > 0 ? await resolveSessionFile(this.locator, this.nativeChild).catch(() => null) : null;
    if (!path) return null;
    const info = await stat(path);
    const tail: TailResume = { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, lineOffset: position };
    const data: ClaudeResumeData = { version: CLAUDE_RESUME_VERSION, generation, state: at as ClaudeFillState | undefined, primaryPath: path, tailPath: path, tail,
      consumedFiles: [[path, position]] };
    return { data, fingerprint: `claude:${path}:${tail.ino}:${tail.size}:${tail.mtimeMs}` };
  }

  childIdsAt(at: unknown): string[] {
    return this.index!.keys('children', (at as ClaudeFillState | undefined)?.revision);
  }

  async checkAt(position: number): Promise<string | null> {
    const path = await resolveSessionFile(this.locator, this.nativeChild).catch(() => null);
    return path ? jsonlCheckAt(path, position) : null;
  }

  recordPath(): Promise<string | null> {
    return resolveSessionFile(this.locator, this.nativeChild).catch(() => null);
  }

  async stamp(): Promise<string | null> {
    const path = await resolveSessionFile(this.locator, this.nativeChild).catch(() => null);
    if (!path) return null;
    const info = await stat(path);
    // Subagents write their own files (one per subagent): a change there must also reach the fill.
    const folder = join(dirname(path), basename(path, '.jsonl'), 'subagents');
    let children = '';
    for (const name of (await readdir(folder).catch(() => [] as string[])).sort()) {
      const child = await stat(join(folder, name)).catch(() => null);
      if (child) children += `|${name}:${child.size}:${child.mtimeMs}`;
    }
    return `${path}:${info.ino}:${info.size}:${info.mtimeMs}${children}`;
  }

  private decoderState(): ClaudeFillState {
    return { revision: this.index!.revision, leaf: this.index!.leaf, lastUuid: this.lastUuid, compaction: this.compaction,
      lineageValid: this.lineageValid, inherited: this.inherited, ownIncrement: this.ownIncrement };
  }
  private restoreState(state: ClaudeFillState): void {
    this.index!.revision = state.revision; this.index!.leaf = state.leaf;
    this.lastUuid = state.lastUuid; this.compaction = state.compaction; this.lineageValid = state.lineageValid;
    this.inherited = state.inherited; this.ownIncrement = state.ownIncrement;
  }

  childRoot(id: string) { return this.index!.get<string[]>('children', id); }

  getLineage(): readonly RecordLineageNode[] | null { return this.lineageValid ? this.index!.values<RecordLineageNode>('lineage') : null; }

  stop(): void {
    this.stopped = true;
    this.reader?.stop();
    this.reader = null;
    this.events = null;
    this.index?.close();
  }

  private async fullRead(path: string, files?: Array<[string, number]>): Promise<void> {
    this.consumedFiles.clear();
    this.lastUuid = null;
    this.lineageValid = true;
    this.inherited = 0;
    this.ownIncrement = false;
    if (files) return this.readIndexedFiles(files);
    await this.reader!.readPrefix((await stat(path)).size, (lines, offsets) => this.emitLines(lines, offsets), { openTail: true });
    if (this.stopped) return;
    this.rememberConsumed(path, this.reader!.consumedBytes);
    // A storage snapshot belongs to this task's primary record, not a descendant's continuation.
    if (this.options?.readMode === 'snapshot') return;
    // 分叉串联接在整份读之后：串上来的那份也是"已有内容"，尾读要交接到链条最后一份上。
    const tailPath = await this.chainForks(path);
    if (tailPath !== path) this.reader!.retarget(tailPath);
  }

  private async readIndexedFiles(files: Array<[string, number]>): Promise<void> {
    for (const [file, bytes] of files) {
      this.openReader(file, this.events!);
      await this.reader!.readPrefix(bytes, (lines, offsets) => this.emitLines(lines, offsets), { openTail: this.options?.readMode !== 'snapshot' && file === files.at(-1)![0] });
      if (this.stopped) return;
      this.rememberConsumed(file, this.reader!.consumedBytes);
    }
  }

  /** `offsets` 只有尾读器读的行才有(分叉文件整份读进来的没有):有它才给工具图记原文位置。 */
  private async emitLines(lines: string[], offsets?: number[]): Promise<void> {
    if (this.stopped || !this.events) return;
    if (offsets && this.reader) this.rememberConsumed(this.reader.currentPath,
      Math.max(this.consumedFiles.get(this.reader.currentPath) ?? 0, this.reader.consumedBytes));
    const events = this.events;
    const path = this.reader?.currentPath;
    const batches: RecordEntry[][] = [];
    emitJsonLines(lines, 'claude', this.warn, (entries) => { if (!this.preparing) batches.push(entries); }, this.options?.fill ? (record) => {
      // A fill read: every entry carries the state its line was decoded from, so a later read can start at that line.
      const before = this.decoderState();
      const entries = this.decodeLine(record);
      for (const entry of entries) entry.state = before;
      return entries;
    } : (record) => this.decodeLine(record),
      offsets && path ? (entries, index) => {
        locateImages(entries, lines[index], offsets[index], path);
        // A subagent's own file is not the record the display file is bound to: its outputs stay inline.
        if (path === this.primaryPath && !this.nativeChild) locateToolOutputs(entries, lines[index], offsets[index], path);
        if (this.options?.fill && path !== this.primaryPath) {
          for (const entry of entries) entry.filePosition = { file: path, offset: offsets[index] };
        }
      } : undefined,
      // Positions are places in the primary record (`startingAt`); a continuation file's lines have none.
      path === this.primaryPath ? offsets : undefined);
    for (const batch of batches) await events.onEntries(batch);
    if (batches.length) await events.onCheckpoint?.();
    if (!this.opening && this.index!.fresh && !this.again) {
      this.again = this.readAgain(events).catch((error: unknown) => this.warn('重读失败', { path, error: (error as Error).message }))
        .finally(() => { this.again = null; });
    }
  }

  private decodeLine(record: Record<string, unknown>): RecordEntry[] {
    // A uuid already read (a continuation file copies its ancestors' lines) is not a new tree line.
    const uuid = typeof record.uuid === 'string' ? record.uuid : null;
    const fresh = uuid !== null && this.index!.visit(uuid, this.index!.revision < this.preindexedThrough);
    const line = fresh ? claudeLine(record, this.index!.set('marks')) : null;
    const kept = line?.node ? this.index!.keep(line.node) : true;
    if (fresh && uuid) {
      if (this.lastUuid === null || record.subtype === 'compact_boundary') this.index!.put('anchors', uuid);
      this.lastUuid = uuid;
    }
    if (this.treeOnly) return [];
    const entries = fresh ? this.decodeRecord(record) : [];
    if (!kept || line?.own) return [];
    return line?.node ? markTurn(withRevertPoint(entries, line.node), line.node) : entries;
  }

  /**
   * Hold a manual compaction for its command line, so both appear in one turn. The command without
   * a boundary waits for failure output. Summary chunks update the held compaction or its named
   * automatic boundary without releasing it early.
   */
  private withCompaction(record: Record<string, unknown>, uuid: string, entries: RecordEntry[]): RecordEntry[] {
    const compaction = entries.find((entry) => entry.event?.kind === 'compaction');
    const anchor = claudeCompactAnchor(record);
    if (anchor && compaction?.event?.kind === 'compaction') this.index!.put('summaries', anchor, compaction.event.compactionId);
    const summary = this.decodeCompactionSummary(record, uuid);
    if (summary) return summary;
    if (compaction?.event?.kind === 'compaction' && compaction.event.trigger === 'manual') {
      this.compaction = compaction;
      return entries.filter((entry) => entry !== compaction);
    }
    const held = this.compaction;
    if (claudeCompactCommand(record) !== null) return this.releaseManualCompaction(record, uuid, entries, held);
    if (held?.event?.kind === 'message') {
      this.compaction = null;
      return failedCompactionEntries(record, uuid, entries, held, held.event.messageId);
    }
    if (!held || entries.length === 0) return entries;
    this.compaction = null;
    return [held, ...entries];
  }

  private decodeCompactionSummary(record: Record<string, unknown>, uuid: string): RecordEntry[] | null {
    const summary = claudeCompactSummary(record);
    if (summary === null) return null;
    const named = this.index!.get<string>('summaries', uuid);
    const at = parseTimestamp(record.timestamp);
    if (named) return [{ key: `claude:${uuid}`, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction_summary_chunk', compactionId: named, text: summary } }];
    const holding = this.compaction;
    if (holding?.event?.kind !== 'compaction') return null;
    const event: NormalizedEvent = { ...holding.event, summary };
    this.compaction = { key: holding.key, ...(holding.at !== undefined ? { at: holding.at } : {}), ...(holding.position !== undefined ? { position: holding.position } : {}), event };
    return [];
  }

  private releaseManualCompaction(record: Record<string, unknown>, uuid: string, entries: RecordEntry[], held: RecordEntry | null): RecordEntry[] {
    if (held?.event?.kind !== 'compaction') {
      this.compaction = entries.find((entry) => entry.event?.kind === 'message') ?? null;
      return [];
    }
    this.compaction = null;
    const at = parseTimestamp(record.timestamp);
    // The person sent it when the compaction began: its end, less how long it took (`compactMetadata.durationMs`).
    const took = held.event.durationMs;
    const sent = held.at !== undefined && took !== undefined ? held.at - took : undefined;
    return [...entries.map((entry) => (sent !== undefined && entry.event?.kind === 'message' ? { ...entry, at: sent } : entry)), { ...held, key: `claude:${uuid}#compaction` },
      boundaryEntry(`claude:${uuid}`, at, { kind: 'turn_end', stopReason: 'end_turn', messageId: uuid })];
  }

  private decodeRecord(record: Record<string, unknown>): RecordEntry[] {
    const uuid = typeof record.uuid === 'string' ? record.uuid : null;
    // A continuation copies ancestor UUIDs unchanged.
    if (!uuid) return [];
    if (!this.nativeChild && record.isSidechain === true) return [];
    if (!this.recordSnapshotLineage(record, uuid)) return [];
    const content = asRecord(record.message)?.content;
    const blocks = Array.isArray(content) ? content.map(asRecord) : [];
    this.rememberToolLaunches(blocks);
    // Pair each launch with the result that supplies its native identity.
    const decoded = this.withCompaction(record, uuid, decodeClaudeRecord(this.nativeChild ? { ...record, isSidechain: false } : record, uuid));
    return [...decoded.flatMap((entry) => this.decodeToolLaunch(entry, record)), ...this.backgroundTaskEntries(record, content, blocks, uuid)];
  }

  private recordSnapshotLineage(record: Record<string, unknown>, uuid: string): boolean {
    if (this.options?.readMode !== 'snapshot' || this.nativeChild || this.reader?.currentPath !== this.primaryPath) return true;
    const parentUuid = record.parentUuid;
    const valid = parentUuid === null || typeof parentUuid === 'string';
    if (valid) this.index!.put('lineage', uuid, { uuid, parentUuid });
    else this.lineageValid = false;
    const parent = this.options.parentLineage;
    if (!parent) return true;
    if (!valid) throw new SessionRecordForkDivergedError();
    if (this.ownIncrement) return true;
    const node = parent[this.inherited];
    if (node?.uuid === uuid && node.parentUuid === parentUuid) {
      this.inherited++;
      return false;
    }
    if (this.inherited === 0 || parentUuid !== parent[this.inherited - 1].uuid) throw new SessionRecordForkDivergedError();
    this.ownIncrement = true;
    return true;
  }

  private rememberToolLaunches(blocks: Array<Record<string, unknown> | null>): void {
    for (const block of blocks) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && (block.name === 'Agent' || block.name === 'Task')) {
        // Replaced, never changed in place: a fill read's per-line state shares it.
        this.index!.put('launches', block.id, { name: block.name, input: block.input });
      }
    }
  }

  private decodeToolLaunch(entry: RecordEntry, record: Record<string, unknown>): RecordEntry[] {
    const event = entry.event;
    if (!event || (event.kind !== 'tool_call' && event.kind !== 'tool_update')) return [entry];
    const launch = this.index!.get<Launch>('launches', event.toolCallId);
    if (!launch) return [entry];
    if (event.kind === 'tool_call') return [];
    const result = asRecord(record.toolUseResult);
    const id = result?.agentId;
    if (typeof id !== 'string' || !id) return [
      { ...entry, key: `${entry.key}#launch`, event: toolCallStart(event.toolCallId, launch.name, 'other', launch.input) },
      entry,
    ];
    const input = asRecord(launch.input);
    this.index!.put('children', id, this.nativeChild ? this.locator.roots : [join(dirname(this.primaryPath!),
      typeof record.sessionId === 'string' ? record.sessionId : this.locator.providerSessionId, 'subagents')]);
    return [
      { ...entry, key: `${entry.key}#spawn`, event: subagentSpawn(id, event.toolCallId, launch.name, input, result) },
      { ...entry, event: { kind: 'tool_update', toolCallId: id, status: event.status } },
      // A foreground agent's result is its finish: the row saying it finished is this line, with its reply.
      ...(result.isAsync !== true && result.status === 'completed' ? [{ ...entry, key: `${entry.key}#done`, event: {
        kind: 'subagent_done', parentRecord: true, toolCallId: id, agentId: id, status: 'completed', ...replyOf(result.content) } } satisfies RecordEntry] : []),
    ];
  }

  /** A recorded Bash launch and its notification share a task ID; subagents use their own identity. */
  // #5117 Phone readers have only the saved record, so decode both Bash task launch and completion to show and clear the background-command count.
  private backgroundTaskEntries(record: Record<string, unknown>, content: unknown, blocks: Array<Record<string, unknown> | null>, uuid: string): RecordEntry[] {
    const at = parseTimestamp(record.timestamp);
    const stamp = at !== undefined ? { at } : {};
    const taskId = asRecord(record.toolUseResult)?.backgroundTaskId;
    if (typeof taskId === 'string' && taskId) return this.backgroundTaskStart(blocks, uuid, stamp, taskId);
    return typeof content === 'string' ? this.backgroundTaskNotification(content, uuid, stamp) : [];
  }

  private backgroundTaskStart(blocks: Array<Record<string, unknown> | null>, uuid: string, stamp: { at?: number }, taskId: string): RecordEntry[] {
    const toolCallId = blocks.find((block) => block?.type === 'tool_result' && typeof block.tool_use_id === 'string')?.tool_use_id;
    if (typeof toolCallId !== 'string') return [];
    this.index!.put('background', taskId);
    return [{ key: `claude:${uuid}#bg-spawn`, ...stamp, event: {
      kind: 'async_task', asyncTaskId: taskId, name: '', taskType: '', description: '', showInTranscript: false, canStop: false, toolCallId,
    } }];
  }

  private backgroundTaskNotification(text: string, uuid: string, stamp: { at?: number }): RecordEntry[] {
    if (!text.includes('<task-notification>')) return [];
    const id = taskNotificationTag(text, 'task-id');
    const status = taskNotificationTag(text, 'status');
    const state = status === 'failed' ? 'failed' : status === 'killed' || status === 'stopped' ? 'stopped' : 'completed';
    // A background agent's notification is the row saying it finished, with its reply (`<result>`).
    if (id && this.childRoot(id)) {
      const result = /<result>([\s\S]*?)<\/result>/.exec(text)?.[1];
      return [{ key: `claude:${uuid}#agent-done`, ...stamp, event: {
        kind: 'subagent_done', parentRecord: true, toolCallId: id, agentId: id, status: state, ...(result !== undefined ? { outputText: result.trim() } : {}) } }];
    }
    if (!id || !this.index!.has('background', id)) return [];
    const toolCallId = taskNotificationTag(text, 'tool-use-id');
    return [{ key: `claude:${uuid}#bg-done`, ...stamp,
      event: { kind: 'async_task_state', asyncTaskId: id, state, ...(toolCallId ? { toolCallId } : {}) } }];
  }

  /** Follow forks that copy the current leaf. A sibling can share anchors without sharing that leaf. */
  private async chainForks(basePath: string): Promise<string> {
    if (this.nativeChild) return basePath;
    let currentPath = basePath;
    let leaf = this.lastUuid;
    const visited = new Set<string>([basePath]);

    for (let hop = 0; hop < FORK_MAX_HOPS; hop += 1) {
      if (!leaf) return currentPath;
      const next = await this.findContinuation(currentPath, leaf, visited);
      if (!next) return currentPath;
      visited.add(next.path);
      this.rememberConsumed(next.path, next.bytes);
      const reader = new TailReader(next.path, 0, { onLines: () => {}, onRestart: () => {}, onError: this.deliveryFailed },
        this.warn, this.options?.fill, this.options?.applyBlock);
      try { await reader.readPrefix((await stat(next.path)).size, lines => this.emitLines(lines), { openTail: true }); }
      finally { reader.stop(); }
      const newLeaf = this.lastUuid;
      if (newLeaf === leaf) return currentPath; // 没带来新记录，别在原地打转
      leaf = newLeaf;
      currentPath = next.path;
    }
    this.warn('claude 分叉链超过跳数上限，后面的分叉未串联', { hops: FORK_MAX_HOPS });
    return currentPath;
  }

  private async findContinuation(
    fromPath: string,
    leaf: string,
    visited: Set<string>
  ): Promise<{ path: string; bytes: number } | null> {
    const candidates = await this.continuationCandidates(fromPath, visited);
    for (const candidate of candidates) {
      // Read only the first message before opening a candidate's whole file.
      // Without this head check, opening one small session read 17 unrelated files (~125 MB) in a real transcript directory.
      const head = await readFirstMessageUuid(candidate.path);
      if (!head || !this.index!.has('anchors', head)) continue;
      const continuation = await readContinuation(candidate.path, leaf);
      if (continuation) return continuation;
    }
    return null;
  }

  private async continuationCandidates(fromPath: string, visited: Set<string>): Promise<Array<{ path: string; mtimeMs: number }>> {
    const dir = dirname(fromPath);
    const fromInfo = await stat(fromPath).catch(() => null);
    if (!fromInfo) return [];

    // A continuation is newer. After compaction it may be smaller than its source.
    const names = await readdir(dir).catch(() => []);
    // ❌ Do not filter this candidate list by size. A continuation after compaction often starts from the compaction point and is smaller than the old file.
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const path = join(dir, name);
      if (visited.has(path)) continue;
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.mtimeMs < fromInfo.mtimeMs) continue;
      candidates.push({ path, mtimeMs: info.mtimeMs });
    }
    candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
    if (candidates.length > FORK_CANDIDATE_LIMIT) {
      this.warn('claude 分叉候选过多，只查了最早的一批', {
        total: candidates.length,
        limit: FORK_CANDIDATE_LIMIT
      });
      candidates.length = FORK_CANDIDATE_LIMIT;
    }

    return candidates;
  }
}

function failedCompactionEntries(record: Record<string, unknown>, uuid: string, entries: RecordEntry[], held: RecordEntry, messageId: string | null | undefined): RecordEntry[] {
  const output = localCommandOutput(record);
  if (output === null) return entries;
  const at = parseTimestamp(record.timestamp);
  // The error is Claude's own words: the row keeps them out of its copy (user-copy-leak).
  const failed: RecordEntry = { key: `claude:${uuid}#compaction`, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction',
    compactionId: messageId ?? uuid, status: 'failed', trigger: 'manual', ...(output ? { error: output } : {}) } };
  return [held, failed, boundaryEntry(`claude:${uuid}`, parseTimestamp(record.timestamp), { kind: 'turn_end', stopReason: 'end_turn', ...(messageId ? { messageId } : {}) })];
}

function subagentSpawn(id: string, toolUseId: string, launchName: string, input: Record<string, unknown> | null, result: Record<string, unknown>): NormalizedEvent {
  const title = [input?.name, input?.description, launchName].find((value): value is string => typeof value === 'string' && value !== '');
  const session = [input?.description, input?.prompt].find((value): value is string => typeof value === 'string' && value !== '');
  return {
    kind: 'subagent', toolCallId: id, subagentSessionId: id,
    ...(title ? { title } : {}),
    ...(session ? { inputSummary: session } : {}),
    status: result.isAsync === true ? 'completed' : 'in_progress',
    parentToolCallId: null, canCancel: false,
    ...(result.isAsync === true ? { background: true } : {}),
    ...(typeof result.resolvedModel === 'string' && result.resolvedModel ? { model: result.resolvedModel } : {}),
    agentToolUseId: toolUseId,
    ...(typeof input?.prompt === 'string' && input.prompt ? { rawInput: input.prompt } : {}),
  };
}

function taskNotificationTag(text: string, name: string) {
  return new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]?.trim();
}

async function readContinuation(path: string, leaf: string): Promise<{ path: string; bytes: number } | null> {
  // 逐行读：续写文件可以超过 V8 单个字符串的上限（约 512 MiB）。读失败照常抛出，不当成「不是续写」跳过。
  const read = { bytes: 0 };
  let continues = false;
  for await (const line of readAllLines(path, undefined, read)) {
    if (line.trim().length === 0) continue;
    // 先做一次子串预判：leaf 不在这一行里，就不用解析它。
    if (!continues && line.includes(leaf) && parseJson(line)?.uuid === leaf) continues = true;
  }
  return continues ? { path, bytes: read.bytes } : null;
}

function fileSignature(path: string): string {
  const info = statSync(path);
  return signatureOf(info);
}

function signatureOf(info: { ino: number; size: number; mtimeMs: number }): string {
  return `${info.ino}:${info.size}:${info.mtimeMs}`;
}

async function claudeReplayFiles(through: ClaudeResumeData, saved: ClaudeCheckpoint): Promise<NativeReplayFile[]> {
  const files = saved.consumedFiles ?? through.consumedFiles ?? [[through.primaryPath, through.tail.lineOffset] as ConsumedFile];
  const last = files.at(-1);
  if (last?.[0] !== through.tailPath || last[1] !== through.tail.lineOffset) {
    throw new Error('The Claude replay files do not reach the committed tail');
  }
  return Promise.all(files.map(async ([path, end, signature]) => {
    const info = await stat(path);
    const matches = path === through.tailPath ? info.ino === through.tail.ino : signature === signatureOf(info);
    if (!matches || info.size < end) throw new Error('A Claude replay file no longer matches its committed identity');
    return { path, ino: info.ino, end };
  }));
}

async function readFirstMessageUuid(path: string): Promise<string | null> {
  // Reuse inventory's bounded positional prefix read (64 KiB blocks, at most 1 MiB).
  // It uses the common LF/UTF-8 framer, so Unicode separators do not consume the line cap.
  const lines = await readFirstLines(path, HEAD_SCAN_MAX_LINES);
  for (const line of lines) {
    const uuid = parseJson(line)?.uuid;
    if (typeof uuid === 'string' && uuid) return uuid;
  }
  return null;
}

/**
 * 找 `<projectRoot>/<项目目录>/<sessionId>.jsonl`。
 *
 * 项目目录名是 cwd 的转义，locator 只给根 —— 与其在这里再造一套转义规则（它随 claude 版本变），
 * 不如把根下的目录列一遍去 stat：一次 readdir + 若干 stat，几十毫秒，而且转义规则怎么变都不会错。
 */
export async function resolveSessionFile(locator: SessionRecordLocator, nativeChild = false): Promise<string> {
  const name = `${nativeChild ? 'agent-' : ''}${locator.providerSessionId}.jsonl`;
  for (const root of locator.roots) {
    if (await isFile(join(root, name))) return join(root, name);
  }
  const hit = await findUnder(locator.roots, '', name);
  if (hit) return hit;
  throw new SessionRecordNotFoundError(
    `找不到 claude 会话记录：sessionId=${locator.providerSessionId}`,
    locator.roots.flatMap((root) => [join(root, name), join(root, '*', name)])
  );
}

// ─── 映射 ────────────────────────────────────────────────────────────────────
// 一行记录是什么意思由 core 的 `readClaudeRecord` 读（导入清单读的是同一份）；这里只解码成领域事件。

/** The tool results one Claude record line holds, decoded as the source decodes them (`readToolOutput`). */
export function claudeToolOutputs(line: Record<string, unknown>): NormalizedEvent[] {
  return decodeClaudeRecord(line, typeof line.uuid === 'string' ? line.uuid : '').flatMap(entry => entry.event?.kind === 'tool_update' ? [entry.event] : []);
}

function decodeClaudeRecord(
  line: Record<string, unknown>,
  uuid: string
): RecordEntry[] {
  const record = readClaudeRecord(line);
  if (record.sidechain) return [];
  const at = parseTimestamp(record.timestamp);
  const stamp = at !== undefined ? { at } : {};
  // An API error line's text is Claude Code's notice, not the agent's words: it is the turn's outcome (`detail`), so it
  // never takes the reply's place after what the agent did say.
  const events = (record.end === 'error' ? record.items.filter((item) => item.kind !== 'text') : record.items)
    .map((item) => toEvent(item, record.messageId, record.steering));
  const entries: RecordEntry[] = events.map((event, index) => ({
    // 一条记录出多条 event 时按块序号加后缀：块数由记录本身定死，重读同一份记录得到同一批 key。
    key: events.length === 1 ? `claude:${uuid}` : `claude:${uuid}#${index}`,
    ...stamp,
    event
  }));
  if (record.end) {
    entries.push(
      boundaryEntry(
        `claude:${uuid}`,
        at,
        { ...(record.end === 'aborted'
          ? { kind: 'turn_aborted' }
          : record.end === 'error'
            ? { kind: 'turn_failed', ...(record.failure ? { detail: record.failure } : {}) }
            : { kind: 'turn_end', stopReason: record.end }),
          ...(record.messageId ? { messageId: record.messageId } : {}) }
      )
    );
  }
  return entries;
}

function toEvent(item: ClaudeRecordItem, messageId: string | null, steering = false): NormalizedEvent {
  switch (item.kind) {
    case 'text':
      return item.text ? { kind: 'message', role: item.role, messageId, text: item.text, ...(steering && item.role === 'user' ? { steering: true } : {}) } : { kind: 'ignored' };
    case 'thinking':
      return item.text ? { kind: 'thinking', messageId, text: item.text } : { kind: 'ignored' };
    case 'compaction':
      return { kind: 'compaction', compactionId: item.id, status: 'completed', trigger: item.trigger,
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}), ...(item.postTokens !== undefined ? { postTokens: item.postTokens } : {}),
        ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}) };
    case 'tool_use':
      return toolCallStart(item.id, item.name, claudeToolKind(item.name), item.input);
    case 'tool_result':
      return claudeToolResult(item);
  }
}

function claudeToolResult(item: Extract<ClaudeRecordItem, { kind: 'tool_result' }>): NormalizedEvent {
  const status = item.isError ? 'failed' : 'completed';
  const text = toolResultText(item.content);
  // The result's pictures go as ACP image blocks, as the live ACP stream has them (148 10-14): the card draws them.
  const images = Array.isArray(item.content) ? item.content.flatMap(toolResultImage) : [];
  // A text projection must not hide the other result blocks from disclosure: any block that is neither text nor a
  // picture keeps the whole result disclosed (#6020).
  const hasOther = Array.isArray(item.content)
    ? item.content.some((block: unknown) => !['text', 'image'].includes(String(asRecord(block)?.type)))
    : typeof item.content !== 'string' && item.content !== undefined;
  const displayed = hasOther ? JSON.stringify(item.content, null, 2) : text;
  return toolCallResult(item.toolUseId, status, {
    ...(item.fileChange ? { contentBlocks: [claudeFilePatch(item.fileChange)] } : {}),
    ...(displayed != null ? { text: displayed } : {}),
    images,
    ...(hasOther ? { rawOutput: item.content } : {}),
  });
}

/** A picture in a tool result, as Claude records it (`{ type: 'image', source: { type: 'base64', media_type, data } }`). */
function toolResultImage(block: unknown): { mimeType: string; data: string }[] {
  const source = asRecord(asRecord(block)?.source);
  if (asRecord(block)?.type !== 'image' || source?.type !== 'base64') return [];
  return typeof source.media_type === 'string' && typeof source.data === 'string' && source.data
    ? [{ mimeType: source.media_type, data: source.data }]
    : [];
}

function toolResultText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    const block = asRecord(item);
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * claude 的工具名 → ACP ToolKind。
 *
 * ACP 的 ToolKind 是**封闭枚举**，`Task`（子 agent）、`mcp__*`（MCP 工具）在里面没有对应档位，
 * 只能落 'other' —— reducer 会把它们折成 unknown-tool-call 并保住工具名。宁可落一档"不认识"，
 * 也❌不要为了让 UI 好看去塞一个语义不对的 kind：那会让子 agent 显示成一次文件读取。
 */
const claudeToolKind = toolKindTable({ read: ['Read', 'NotebookRead'], edit: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'], execute: ['Bash', 'BashOutput', 'KillShell'], search: ['Grep', 'Glob'], fetch: ['WebFetch', 'WebSearch'] });

/** The text a foreground agent's result hands back (`toolUseResult.content`). */
function replyOf(content: unknown): { outputText?: string } {
  if (!Array.isArray(content)) return {};
  const text = content.map((part: unknown) => asRecord(part)?.text).filter((part): part is string => typeof part === 'string').join('\n');
  return text ? { outputText: text } : {};
}

/**
 * A prompt read back carries the point a revert steps back to, as its live receipt did (`_meta.guguRevert`):
 * claude-agent-acp reverts to before a prompt by its uuid, files included. The first prompt has no earlier entry to go
 * back to, so it has none.
 */
function withRevertPoint(entries: RecordEntry[], node: RecordNode): RecordEntry[] {
  if (node.kind !== 'prompt' || node.parent === null) return entries;
  return entries.map((entry) => hasEvent(entry) && entry.event.kind === 'message' && entry.event.role === 'user'
    ? { ...entry, event: { ...entry.event, revertAnchor: node.id, revertFiles: true as const } } : entry);
}

/**
 * A local command's output line: Claude's `system` `local_command` line, or a person line holding
 * `<local-command-stdout>`. Its text without the tags, or null for any other line.
 */
function localCommandOutput(record: Record<string, unknown>): string | null {
  const message = record.message as { content?: unknown } | undefined;
  const raw = record.type === 'system' ? record.content : message?.content;
  const content = typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw as Array<{ text?: unknown }>).map((part) => (typeof part.text === 'string' ? part.text : '')).join('') : '';
  if (record.type === 'system' ? record.subtype !== 'local_command' : record.type !== 'user' || !content.trimStart().startsWith('<local-command-stdout>')) return null;
  return content.replace(/<\/?local-command-std(?:out|err)>/g, '').trim();
}
