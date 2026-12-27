import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { readFirstLines } from '@gugu/core/local/agent/transcriptInventory';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';
import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { isReceiptTurn } from '@gugu/core/local/agent/transcriptSource';

import { claudeFilePatch } from '../../acp/transport/claude-file-patch';
import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import { claudeCompactAnchor, claudeCompactCommand, claudeCompactSummary, readClaudeRecord, type ClaudeRecordItem } from '@gugu/core/local/agent/transcriptSources/claudeCode';

import {
  type RecordEntry,
  type RecordLineageNode,
  type SessionRecordLocator,
  type SessionRecordResume,
  type SessionRecordSource,
  type SessionRecordSourceEvents
} from '../contract';
import { findUnder, isFile } from './find-file';
import { locateImages } from './record-images';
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
import { TailReader, type TailResume } from './tail-reader';
import { claudeLine } from './claude-branches';
import { hasEvent, initialTree, keepNode, markTurn, type RecordFork, type RecordNode, type TreeState } from './record-tree';
import { withSubagentSources } from './subagent-sources';


/** 续读点里那份 claude 自己的数据。形状或读法变了就升版本号,老存档一律作废重读（升哪个号：`turn-fold.ts` @@@version-knobs）。8: 读出压缩和 `/compact` 那一轮。9: 压缩的摘要和被拒的 `/compact`（`withCompaction`）。10: 失败的 `/compact` 按它报错输出那行的 id（`failedCompactionEntries`）。 */
// 11: remember which background commands a later task notification can finish across a resume.
const CLAUDE_RESUME_VERSION = 11;
type Launch = { name: string; input: unknown };
type ClaudeResumeData = {
  version: number;
  primaryPath: string;
  tailPath: string;
  tail: TailResume;
  seenUuids: string[];
  lastUuid: string | null;
  launches: Record<string, Launch>;
  backgroundTasks: string[];
  childRoots: Record<string, string[]>;
  /** Includes earlier files in a continuation chain, not just the live tail. */
  consumedFiles?: Array<[string, number]>;
  /** The conversation tree's forks and newest line (`record-tree.ts`). */
  forks?: RecordFork[];
  /** A compaction the person asked for, held for their `/compact` line, or that line held for its output (`withCompaction`). */
  compaction?: RecordEntry | null;
  /** An automatic compaction's summary line → that compaction (`withCompaction`). */
  summaries?: Record<string, string>;
  leaf?: string | null;
};

/** 分叉扫描的候选上限。超了就报出去 —— ❌ 不许静默截断后当作"没有分叉"。 */
const FORK_CANDIDATE_LIMIT = 128;

/** 分叉链最长跳数。真实场景 1-2 跳；给上限是为了让"记录互相引用成环"不会变成死循环。 */
const FORK_MAX_HOPS = 8;

/** 首条消息之前只有几行元数据；读到这么多行还没见到消息就当它不是续写。 */
const HEAD_SCAN_MAX_LINES = 50;

/** A continuation is handed on in batches of about this many characters: the tail reader's segment (1 MiB). */
const CONTINUATION_BATCH_CHARS = 1 << 20;

export function createClaudeJsonlSource(
  locator: SessionRecordLocator,
  options?: SessionRecordSourceOptions,
  nativeChild = false,
): SessionRecordSource {
  const root = new ClaudeJsonlSource(locator, options, nativeChild);
  return withSubagentSources(
    root,
    (id) => createClaudeJsonlSource({ ...locator, providerSessionId: id, roots: root.childRoots[id] }, options, true),
    () => createClaudeJsonlSource(locator, options, nativeChild),
    options,
  );
}

class ClaudeJsonlSource implements SessionRecordSource {
  private readonly warn: RecordSourceWarn;
  private launches: Record<string, Launch> = {};
  /** See `withCompaction`. */
  private compaction: RecordEntry | null = null;
  /** See `withCompaction`. */
  private summaries: Record<string, string> = {};
  /** 这份记录里起过的后台命令的任务 id:它们的 `<task-notification>` 才写成「跑完了」。 */
  private backgroundTasks = new Set<string>();
  childRoots: Record<string, string[]> = {};
  private events: SessionRecordSourceEvents | null = null;
  private reader: TailReader | null = null;
  private seenUuids = new Set<string>();
  /** Hold entries until the live tree is known; rewinds can make a fresh read discard old branches. */
  private tree: TreeState = initialTree();
  private knownForks: RecordFork[] = [];
  private marks = new Set<string>();
  private again: Promise<void> | null = null;
  /** A read of existing lines (whole, or from a resume point) is under way: a fork it meets is read again by `readWhole`. */
  private reading = false;
  /** 定位出来的那份主文件（分叉链的头）。续读点靠它判「还是不是同一条会话」。 */
  private primaryPath: string | null = null;
  /** 链条当前的末端记录。分叉串联只认它，所以要显式跟着走，❌ 别指望从 Set 里"最后一个"捞。 */
  private lastUuid: string | null = null;
  // Verified on Claude 2.1.266: a continuation starts at the first turn or the latest compact boundary.
  /** Continuations copy from the first message or a compact boundary, whose UUID anchors the new file. */
  private anchors = new Set<string>();
  private stopped = false;
  private lineage: RecordLineageNode[] = [];
  private lineageValid = true;
  private inherited = 0;
  private ownIncrement = false;
  private consumedFiles = new Map<string, number>();
  // Read by nothing since the archive budget went; it stays while `fullRead` (a frozen legacy whole read, see
  // scripts/checks/native-history-reads.cjs) resets it, and goes with that read.
  private consumedBytes = 0;

  private rememberConsumed(path: string, bytes: number): void {
    this.consumedBytes += bytes - (this.consumedFiles.get(path) ?? 0);
    this.consumedFiles.set(path, bytes);
  }

  constructor(
    readonly locator: SessionRecordLocator,
    private readonly options?: SessionRecordSourceOptions,
    private readonly nativeChild = false,
  ) {
    this.warn = warnOf(options);
  }

  async start(events: SessionRecordSourceEvents, resume?: SessionRecordResume): Promise<void> {
    this.events = events;
    // The file the saved read was of, when there is one: found again without searching the roots for it.
    const path = await resolveSessionFile(this.locator, this.nativeChild, (resume?.data as ClaudeResumeData | undefined)?.primaryPath);
    // @@@stopped-mid-start - `stop` drops the reader while a start waits on a read: the start ends there.
    if (this.stopped) return;
    this.primaryPath = path;
    this.openReader(path, events);
    this.resetTree();
    this.reading = true;
    try {
      const resumed = this.options?.readMode !== 'snapshot' && resume ? await this.resumeRead(path, resume) : false;
      if (this.stopped) return;
      if (!resumed || this.tree.fresh) {
        // Invalidate a saved timeline before rereading so its dedupe cannot drop the replacement history.
        if (resume) await events.onReset('source_replaced');
        await this.readWhole(path, events);
      }
    } finally {
      this.reading = false;
    }
    if (this.stopped) return;
    if (this.options?.readMode === 'snapshot') {
      if (!this.nativeChild && this.options.parentLineage && this.inherited === 0) throw new SessionRecordForkDivergedError();
    } else this.reader!.start();
  }

  /**
   * The whole record, handed on as it is read; again if the read found a fork it did not know: what it handed on had
   * the abandoned branch, so the reader is reset first.
   */
  private async readWhole(path: string, events: SessionRecordSourceEvents): Promise<void> {
    for (let pass = 0; ; pass += 1) {
      if (this.tree.fresh) {
        this.knownForks = this.tree.forks;
        if (pass > 0) await events.onReset('source_replaced');
      }
      this.openReader(path, events);
      this.resetTree();
      this.compaction = null;
      this.summaries = {};
      await this.fullRead(path);
      if (!this.tree.fresh || this.stopped) return;
    }
  }

  private resetTree(): void {
    this.tree = initialTree(this.knownForks);
    this.marks = new Set();
  }

  /** A live tail met a fork: what was handed out is wrong, so read the record again knowing it. */
  private async readAgain(events: SessionRecordSourceEvents): Promise<void> {
    this.knownForks = this.tree.forks;
    this.reader?.stop();
    await events.onReset('source_replaced');
    await this.start(events);
  }

  private openReader(path: string, events: SessionRecordSourceEvents): void {
    this.reader?.stop();
    this.reader = new TailReader(
      path,
      pollInterval(this.options),
      {
        onLines: (lines, offsets) => this.emitLines(lines, offsets),
        onRestart: (reason) => {
          // 先清去重表再转发：TailReader 在 onRestart 之后紧接着把整份文件当"新行"送进来，
          // 不清的话每一条都会撞上 seenUuids 被丢掉 —— 订阅者拿到一条空时间线。
          this.launches = {};
          this.backgroundTasks.clear();
          this.compaction = null;
          this.summaries = {};
          this.childRoots = {};
          this.seenUuids = new Set();
          this.lastUuid = null;
          this.anchors = new Set();
          this.consumedFiles.clear();
          this.consumedBytes = 0;
          this.knownForks = [];
          this.resetTree();
          events.onReset(reason);
        }
      },
      this.warn,
      this.options?.readBounds
    );
  }

  /** Resume only if the saved chain tail still matches its file identity, size and mtime. */
  // A changed fork tail means history may have been rewritten. Continuing at the old offset can silently omit the middle of the record.
  private async resumeRead(path: string, resume?: SessionRecordResume): Promise<boolean> {
    const data = resume?.data as ClaudeResumeData | undefined;
    if (!data || data.version !== CLAUDE_RESUME_VERSION) return false;
    if (data.primaryPath !== path) return false;
    // Legacy single-file cursors already carry the consumed offset. A legacy
    // fork cursor lacks the earlier file offsets, so rebuild it once.
    if (!data.consumedFiles && data.tailPath !== path) return false;
    this.consumedFiles.clear();
    this.consumedBytes = 0;
    for (const [file, bytes] of data.consumedFiles ?? [[path, data.tail.lineOffset]]) {
      this.rememberConsumed(file, bytes);
    }
    // 链末先自己走一遍：它要是变了，说明中间出现过新的分叉文件。
    const tailPath = await this.chainForks(path).catch(() => null);
    if (this.stopped) return false;
    if (tailPath === null || tailPath !== data.tailPath) return false;
    if (tailPath !== path) this.reader!.retarget(tailPath);
    this.launches = data.launches;
    this.backgroundTasks = new Set(data.backgroundTasks);
    this.compaction = data.compaction ?? null;
    this.summaries = data.summaries ?? {};
    this.childRoots = data.childRoots;
    this.seenUuids = new Set(data.seenUuids);
    this.lastUuid = data.lastUuid;
    this.knownForks = data.forks ?? [];
    this.tree = { ...initialTree(this.knownForks), leaf: data.leaf ?? null };
    const ok = await this.reader!.resumeFrom(data.tail, (lines, offsets) => this.emitLines(lines, offsets));
    if (!ok) {
      // Reset dedupe before the caller rereads a changed tail.
      this.seenUuids = new Set();
      this.lastUuid = null;
      return false;
    }
    return true;
  }

  async resumePoint(): Promise<SessionRecordResume | null> {
    if (this.options?.readMode === 'snapshot') return null;
    // 存档在拆除时取,紧接着同步 stop() 把 this.reader 置空 —— await 之后只认这一刻的 reader。
    const reader = this.reader;
    if (!reader || !this.primaryPath) return null;
    this.rememberConsumed(reader.currentPath, Math.max(this.consumedFiles.get(reader.currentPath) ?? 0, reader.consumedBytes));
    const tail = await reader.resumePoint();
    if (!tail) return null;
    this.rememberConsumed(reader.currentPath, Math.max(this.consumedFiles.get(reader.currentPath) ?? 0, tail.lineOffset));
    const data: ClaudeResumeData = {
      version: CLAUDE_RESUME_VERSION,
      primaryPath: this.primaryPath,
      tailPath: reader.currentPath,
      tail,
      seenUuids: [...this.seenUuids],
      lastUuid: this.lastUuid,
      launches: this.launches,
      backgroundTasks: [...this.backgroundTasks],
      compaction: this.compaction,
      summaries: this.summaries,
      childRoots: this.childRoots,
      consumedFiles: [...this.consumedFiles],
      forks: this.tree.forks,
      leaf: this.tree.leaf,
    };
    return {
      data,
      fingerprint: `claude:${this.primaryPath}:${tail.ino}:${tail.size}:${tail.mtimeMs}`
    };
  }

  async catchUp(): Promise<void> {
    if (this.options?.readMode === 'snapshot') return;
    await this.reader?.catchUp();
    await this.again;
  }

  recordPath(): Promise<string | null> {
    return resolveSessionFile(this.locator, this.nativeChild, this.primaryPath).catch(() => null);
  }

  async stamp(): Promise<string | null> {
    const path = await resolveSessionFile(this.locator, this.nativeChild, this.primaryPath).catch(() => null);
    if (!path) return null;
    const info = await stat(path);
    // Subagents write their own files (one per subagent): a change there changes the stamp too.
    const folder = join(dirname(path), basename(path, '.jsonl'), 'subagents');
    let children = '';
    for (const name of (await readdir(folder).catch(() => [] as string[])).sort()) {
      const child = await stat(join(folder, name)).catch(() => null);
      if (child) children += `|${name}:${child.size}:${child.mtimeMs}`;
    }
    return `${path}:${info.ino}:${info.size}:${info.mtimeMs}${children}`;
  }

  getLineage(): readonly RecordLineageNode[] | null { return this.lineageValid ? this.lineage : null; }

  stop(): void {
    this.stopped = true;
    this.reader?.stop();
    this.reader = null;
    this.events = null;
  }

  private async fullRead(path: string): Promise<void> {
    this.consumedFiles.clear();
    this.consumedBytes = 0;
    this.launches = {};
    this.backgroundTasks = new Set();
    this.childRoots = {};
    this.seenUuids = new Set();
    this.lastUuid = null;
    this.anchors = new Set();
    this.lineage = [];
    this.lineageValid = true;
    this.inherited = 0;
    this.ownIncrement = false;
    await this.reader!.readFromStart((lines, offsets) => this.emitLines(lines, offsets));
    if (this.stopped) return;
    this.rememberConsumed(path, this.reader!.consumedBytes);
    // A storage snapshot belongs to this task's primary record, not a descendant's continuation.
    if (this.options?.readMode === 'snapshot') return;
    // 分叉串联接在整份读之后：串上来的那份也是"已有内容"，尾读要交接到链条最后一份上。
    const tailPath = await this.chainForks(path);
    if (this.stopped) return;
    if (tailPath !== path) this.reader!.retarget(tailPath);
  }

  /** `offsets` 只有尾读器读的行才有(串进来的续接文件的行没有):有它才给工具图记原文位置。 */
  private emitLines(lines: string[], offsets?: number[]): void {
    if (this.stopped || !this.events) return;
    if (offsets && this.reader) this.rememberConsumed(this.reader.currentPath,
      Math.max(this.consumedFiles.get(this.reader.currentPath) ?? 0, this.reader.consumedBytes));
    const events = this.events;
    const path = this.reader?.currentPath;
    emitJsonLines(lines, 'claude', this.warn, (entries, size) => events.onEntries(entries, size), (record) => this.decodeLine(record),
      offsets && path ? (entries, index) => locateImages(entries, lines[index], offsets[index], path) : undefined);
    if (!this.reading && this.tree.fresh && !this.again) {
      this.again = this.readAgain(events).catch((error: unknown) => this.warn('重读失败', { path, error: (error as Error).message }))
        .finally(() => { this.again = null; });
    }
  }

  private decodeLine(record: Record<string, unknown>): RecordEntry[] {
    // A uuid already read (a continuation file copies its ancestors' lines) is not a new tree line.
    const fresh = typeof record.uuid === 'string' && !this.seenUuids.has(record.uuid);
    const line = fresh ? claudeLine(record, this.marks) : null;
    const kept = line?.node ? keepNode(this.tree, line.node) : true;
    const entries = this.decodeRecord(record);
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
    if (anchor && compaction?.event?.kind === 'compaction') this.summaries = { ...this.summaries, [anchor]: compaction.event.compactionId };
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
    const named = this.summaries[uuid];
    const at = parseTimestamp(record.timestamp);
    if (named) return [{ key: `claude:${uuid}`, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction_summary_chunk', compactionId: named, text: summary } }];
    const holding = this.compaction;
    if (holding?.event?.kind !== 'compaction') return null;
    const event: NormalizedEvent = { ...holding.event, summary };
    this.compaction = { key: holding.key, ...(holding.at !== undefined ? { at: holding.at } : {}), event };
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
    if (!uuid || this.seenUuids.has(uuid)) return [];
    if (this.seenUuids.size === 0 || record.subtype === 'compact_boundary') this.anchors.add(uuid);
    this.seenUuids.add(uuid);
    this.lastUuid = uuid;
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
    if (valid) this.lineage.push({ uuid, parentUuid });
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
        this.launches = { ...this.launches, [block.id]: { name: block.name, input: block.input } };
      }
    }
  }

  private decodeToolLaunch(entry: RecordEntry, record: Record<string, unknown>): RecordEntry[] {
    const event = entry.event;
    if (!event || (event.kind !== 'tool_call' && event.kind !== 'tool_update')) return [entry];
    const launch = this.launches[event.toolCallId];
    if (!launch) return [entry];
    if (event.kind === 'tool_call') return [];
    const result = asRecord(record.toolUseResult);
    const id = result?.agentId;
    if (typeof id !== 'string' || !id) return [
      { ...entry, key: `${entry.key}#launch`, event: toolCallStart(event.toolCallId, launch.name, 'other', launch.input) },
      entry,
    ];
    const input = asRecord(launch.input);
    this.childRoots = { ...this.childRoots, [id]: this.nativeChild ? this.locator.roots : [join(dirname(this.primaryPath!),
      typeof record.sessionId === 'string' ? record.sessionId : this.locator.providerSessionId, 'subagents')] };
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
    this.backgroundTasks.add(taskId);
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
    if (id && this.childRoots[id]) {
      const result = /<result>([\s\S]*?)<\/result>/.exec(text)?.[1];
      return [{ key: `claude:${uuid}#agent-done`, ...stamp, event: {
        kind: 'subagent_done', parentRecord: true, toolCallId: id, agentId: id, status: state, ...(result !== undefined ? { outputText: result.trim() } : {}) } }];
    }
    if (!id || !this.backgroundTasks.has(id)) return [];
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
      this.rememberConsumed(next.path, await this.emitContinuation(next.path, next.size));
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
  ): Promise<{ path: string; size: number } | null> {
    const candidates = await this.continuationCandidates(fromPath, visited);
    for (const candidate of candidates) {
      // Read only the first message before opening a candidate's whole file.
      // Without this head check, opening one small session read 17 unrelated files (~125 MB) in a real transcript directory.
      const head = await readFirstMessageUuid(candidate.path);
      if (!head || !this.anchors.has(head)) continue;
      if (await holdsLeaf(candidate.path, leaf, candidate.size)) return candidate;
    }
    return null;
  }

  /**
   * @@@continuation-stream - a continuation's lines go to `emitLines` a segment at a time, as the tail reader's do, and
   * are not kept: a continuation file can be as large as the record it continues, and the fold's heap must not grow with it.
   * Returns how far the file was read.
   */
  private async emitContinuation(path: string, end: number): Promise<number> {
    const read = { bytes: 0 };
    let lines: string[] = [];
    let chars = 0;
    for await (const line of readAllLines(path, undefined, read, end)) {
      if (line.trim().length === 0) continue;
      lines.push(line);
      chars += line.length;
      if (chars < CONTINUATION_BATCH_CHARS) continue;
      this.emitLines(lines);
      lines = [];
      chars = 0;
    }
    if (lines.length > 0) this.emitLines(lines);
    return read.bytes;
  }

  /**
   * Files that may continue `fromPath`, oldest first, each with how far it is read. With read bounds, the files and
   * their lengths are those the first fold to look found (`ReadBounds`): a fork made or grown meanwhile is not read.
   */
  private async continuationCandidates(fromPath: string, visited: Set<string>): Promise<Array<{ path: string; size: number }>> {
    const bounds = this.options?.readBounds;
    const found = bounds ? await bounds.found(`continues:${fromPath}`, async () => (await continuationFiles(fromPath)).map(({ path, size }) => {
      bounds.size(path, size);
      return path;
    })) : null;
    const listed = bounds && found ? (await Promise.all(found.map(async (path) => {
      const info = await stat(path).catch(() => null);
      return info ? [{ path, size: bounds.size(path, info.size) }] : [];
    }))).flat() : await continuationFiles(fromPath);
    const candidates = listed.filter(({ path }) => !visited.has(path));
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
  // The error is Claude's own words: the row keeps them out of its copy (user-copy-leak). The line that holds them is the
  // compaction's: live, the adapter names it (its error output's frame carries this uuid), as it names a boundary line.
  const failed: RecordEntry = { key: `claude:${uuid}#compaction`, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction',
    compactionId: uuid, status: 'failed', trigger: 'manual', ...(output ? { error: output } : {}) } };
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

/** The `.jsonl` files beside `fromPath` written since it was, oldest first, with their lengths. */
async function continuationFiles(fromPath: string): Promise<Array<{ path: string; size: number }>> {
  const dir = dirname(fromPath);
  const fromInfo = await stat(fromPath).catch(() => null);
  if (!fromInfo) return [];
  // A continuation is newer. After compaction it may be smaller than its source.
  const names = await readdir(dir).catch(() => []);
  // ❌ Do not filter this candidate list by size. A continuation after compaction often starts from the compaction point and is smaller than the old file.
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const path = join(dir, name);
    if (path === fromPath) continue;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || info.mtimeMs < fromInfo.mtimeMs) continue;
    files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
  }
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return files.map(({ path, size }) => ({ path, size }));
}

/** Whether the file's first `end` bytes hold the line `leaf`, read a line at a time and kept nowhere. */
async function holdsLeaf(path: string, leaf: string, end: number): Promise<boolean> {
  // 逐行读：续写文件可以超过 V8 单个字符串的上限（约 512 MiB）。读失败照常抛出，不当成「不是续写」跳过。
  for await (const line of readAllLines(path, undefined, undefined, end)) {
    // 先做一次子串预判：leaf 不在这一行里，就不用解析它。
    if (line.includes(leaf) && parseJson(line)?.uuid === leaf) return true;
  }
  return false;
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
/**
 * The session's record file: the one the harness reported (`locator.recordPath`); else `known` (where it was found
 * before) while it is still a file of that name under one of the roots; else the roots are searched, which for a
 * person's config root is every project in it.
 */
export async function resolveSessionFile(locator: SessionRecordLocator, nativeChild = false, known?: string | null): Promise<string> {
  const name = `${nativeChild ? 'agent-' : ''}${locator.providerSessionId}.jsonl`;
  // The file the harness reported itself is the record: read it, ❌ search another root for one by the same name.
  if (!nativeChild && locator.recordPath) {
    if (await isFile(locator.recordPath)) return locator.recordPath;
    throw new SessionRecordNotFoundError(`claude 会话记录还没写出来：${locator.recordPath}`, [locator.recordPath]);
  }
  if (known && basename(known) === name && locator.roots.some((root) => known.startsWith(join(root, sep))) && await isFile(known)) return known;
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
  const items = record.end === 'error' ? record.items.filter((item) => item.kind !== 'text') : record.items;
  const inputs = inputRuns(items, record.messageId);
  const events = items.map((item, index) => inputs[index]
    ? toEvent(item, inputs[index].messageId, record.steering || inputs[index].run > 0)
    : toEvent(item, record.messageId, record.steering));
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

/**
 * @@@merged-inputs - Claude takes the inputs that queued while it worked in together, as one user line with a text
 * block each (`mergedSendUuids`): a delivery and the words the person typed after it land in one line. Under one
 * message id they would fold into one text, the envelope first, and read as the person's words. Each run of blocks
 * from one source is a message of its own: deliveries side by side stay one batch, as the delivery reader reads them,
 * and each block drawn as a receipt is alone, as its reader takes the whole text. A later run goes into the same turn
 * (`steering`). `null` at an index = not a user text block.
 */
function inputRuns(items: readonly ClaudeRecordItem[], messageId: string | null): Array<{ messageId: string | null; run: number } | null> {
  let run = -1;
  let last: 'delivery' | 'receipt' | 'words' | null = null;
  return items.map((item) => {
    if (item.kind !== 'text' || item.role !== 'user') return null;
    const source = isDeliveryEnvelope(item.text) ? 'delivery' : isReceiptTurn(item.text) ? 'receipt' : 'words';
    if (source !== last || source === 'receipt') {
      run += 1;
      last = source;
    }
    return { messageId: run === 0 || messageId === null ? messageId : `${messageId}#${run}`, run };
  });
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
