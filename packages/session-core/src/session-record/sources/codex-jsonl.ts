import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { codexRolloutPath, codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';

import { codexFilePatches } from '../../acp/transport/codex-file-patches';
import { CODEX_IMAGE_TOOL, codexGeneratedImage } from '../../acp/transport/codex-generated-image';
import { codexMcpCall } from '../../acp/transport/codex-mcp-call';
import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import { readCodexRecord, type CodexRecord, type CodexRecordItem } from '@gugu/core/local/agent/transcriptSources/codex';

import type { RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import { createJsonlTailSource } from './jsonl-tail-source';
import { CodexRecordEvents } from './codex-record-events';
import { RECORD_START, type RecordNode } from './record-tree';
import type { RecordDiskIndex } from './record-disk-index';
import { openWindowByteSource } from '../window-cache/file-source';
import { childState, withSubagentSources } from './subagent-sources';
import {
  SessionRecordNotFoundError,
  SessionRecordNotWrittenError,
  asRecord,
  boundaryEntry,
  parseTimestamp,
  type SessionRecordSourceOptions,
  toolCallResult,
  toolCallStart,
  toolKindTable,
  failedBoundary,
} from './shared';


/** 目录并发下钻宽度。codex 按 年/月/日 分层，一台常用机上有几千个日期目录(本机实测 34882 份 rollout)。 */
const DIR_CONCURRENCY = 16;

/**
 * 一条记录在链上的位置。
 *
 * key 用**序号**而不是 codex 自己的 id:`--resume` 后 codex 会把 item id 重编号，
 * 拿它当身份键会让同一件事在恢复前后各算一次(历史直接翻倍)。序号只由「这份文件从头数到这里」
 * 决定，同一份文件读多少遍都一样;续读时随续读点装回去，接着数。
 */
type Child = { id: string; name: string; callId: string; session?: string; model?: string };
type Ordinals = {
  turn: number; item: number; userSeen: boolean;
  /** The previous line on the chain and the logical end of the turn stack on disk. */
  last: string; threadTurns: number;
  /** The running turn's own id (`task_started.turn_id`), null when its line has none. */
  turnId: string | null;
  /**
   * @@@codex-output-items - Codex's history is the items it completes in a turn (`item_completed` `AgentMessage` /
   * `Reasoning`), each written just before the model output it names. A record that writes them (`outputItems`) shows
   * only the outputs Codex completed: one with no item (the handoff summary a `/compact` turn writes) is `held` until
   * its turn says what it is: a completed compaction takes it as its summary; anything else lets it out at the turn's end.
   */
  outputItems: boolean; completedGroup: number; heldGroup: number; heldCount: number;
  /**
   * @@@codex-user-item - The person's message last read, until Codex says its id for it: Codex records the prompt
   * (`response_item`) and on the next line completes it as a `UserMessage` item, whose id is the one the app-server gives
   * the live message and its receipt. That line gives the message the id (`guguNativeMessageId`), as the runtime's has.
   */
  userMessage: string | null;
};

const initialOrdinals = (): Ordinals => ({ turn: 0, item: -1, userSeen: false, last: RECORD_START, threadTurns: 0, turnId: null,
  outputItems: false, completedGroup: 0, heldGroup: 0, heldCount: 0, userMessage: null });
const CALLS = 'codex-calls', CHILDREN = 'codex-children', CHILD_NAMES = 'codex-child-names', THREAD_TURNS = 'codex-thread-turns';

type HeldOutput = { entry: RecordEntry; previous: number | null };
const heldRows = (state: Ordinals) => `codex-held:${state.heldGroup}`;
const heldItems = (state: Ordinals) => `codex-held-items:${state.heldGroup}`;
const completedItems = (state: Ordinals) => `codex-completed:${state.completedGroup}`;

function holdOutput(index: RecordDiskIndex, state: Ordinals, id: string, entry: RecordEntry): void {
  const previous = index.get<number>(heldItems(state), id) ?? null;
  const key = ++state.heldCount;
  index.put(heldRows(state), String(key), { entry, previous } satisfies HeldOutput);
  index.put(heldItems(state), id, key);
}

function releaseOutput(index: RecordDiskIndex, state: Ordinals, id: string): RecordEntry[] {
  const released: RecordEntry[] = [];
  const rows = heldRows(state);
  const items = heldItems(state);
  let key = index.get<number | null>(items, id) ?? null;
  if (key === null) return released;
  while (key !== null) {
    const row: HeldOutput | undefined = index.get<HeldOutput>(rows, String(key));
    if (!row) throw new Error('Missing Codex held output row');
    released.push(row.entry);
    index.put(rows, String(key), null);
    key = row.previous;
  }
  index.put(items, id, null);
  return released.reverse();
}

function drainOutput(index: RecordDiskIndex, state: Ordinals): RecordEntry[] {
  const released: RecordEntry[] = [];
  const rows = heldRows(state);
  for (let key = 1; key <= state.heldCount; key++) {
    const row = index.get<HeldOutput | null>(rows, String(key));
    if (row) released.push(row.entry);
  }
  state.heldGroup++;
  state.heldCount = 0;
  return released;
}

export function createCodexJsonlSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions, nativeChild = false, ancestors: ReadonlySet<string> = new Set()): SessionRecordSource {
  const lineage = new Set(ancestors);
  lineage.add(locator.providerSessionId);
  const root = createJsonlTailSource<Ordinals>(locator, { ...options, tailDriver: 'external' }, {
    name: 'codex',
    // 11: a fork reads its parent's prefix (history_base in a plainly named rollout); state saved before that never did.
    // 12: outputs are held until Codex completes them as items (`@@@codex-output-items`).
    // 13: messages carry Codex's own item ids (`@@@codex-user-item`).
    // 14: a native image generation keeps its original slot and explicit terminal status.
    // 15: historical decoder indexes are committed independently of the small scalar state.
    resumeVersion: 15,
    resolve: () => options?.readMode === 'snapshot' || nativeChild ? resolveRolloutFile(locator, options?.readMode === 'snapshot') : resolveLiveRollout(locator),
    watch: (failed) => new CodexRecordEvents({ ...locator, roots: threadRoots(locator) }, failed),
    continuesElsewhere: true,
    // A child's record is named by a line already written in its parent's: one that is missing is a failure.
    ...(nativeChild ? {} : { awaitsRecord: true as const, locatesOutputs: true as const }),
    prefixes: (path) => rolloutPrefixes(locator, path),
    initial: () => initialOrdinals(),
    snapshot: (ordinals) => ({ ...ordinals }),
    childIds: (index, revision) => index.keys(CHILDREN, revision),
    node: codexRecordNode,
    decode: (record, ordinals, index) => decodeCodexLine(record, ordinals, index!, locator, nativeChild, lineage),
  });
  return withSubagentSources(
    root,
    // A child's pictures are in its own file: a place kept for them would point into the root record.
    (id) => {
      const suffix = createHash('sha256').update(id).digest('hex').slice(0, 16);
      const childOptions = options && { ...options, fill: undefined, ...(options.indexFile ? { tailDriver: 'external' as const } : {}), indexFile: options.indexFile && `${options.indexFile}-${suffix}` };
      return createCodexJsonlSource({ ...locator, recordPath: undefined, providerSessionId: id }, childOptions, true, lineage);
    },
    () => createCodexJsonlSource(locator, options, nativeChild, ancestors),
    options,
  );
}

function codexRecordNode(record: Record<string, unknown>, ordinals: Ordinals, index: RecordDiskIndex): RecordNode {
  // 序号按**每一条记录**推进，不按「解出了 event 的记录」推进:
  // 这样以后给某个记录类型补上解码，已有 key 不会整体错位。回退掉的行也照样数。
  const codex = readCodexRecord(record);
  ordinals.item += 1;
  if (codex.turnStart) {
    ordinals.turn += 1;
    ordinals.item = 0;
  }
  const id = `${ordinals.turn}:${ordinals.item}`;
  const parent = ordinals.last;
  ordinals.last = id;
  const rollback = rolledBackTurns(record);
  if (rollback !== null) {
    const back = rollBack(ordinals, rollback, index);
    return { id, parent: back === undefined ? parent : back, kind: 'rewind' };
  }
  if (!codex.turnStart) return { id, parent, kind: 'line' };
  index.put(THREAD_TURNS, String(++ordinals.threadTurns), parent);
  const turnId = asRecord(record.payload)?.turn_id;
  ordinals.turnId = typeof turnId === 'string' && turnId ? turnId : null;
  return { id, parent, kind: 'prompt' };
}

function decodeCodexLine(
  record: Record<string, unknown>, ordinals: Ordinals, index: RecordDiskIndex, locator: SessionRecordLocator,
  nativeChild: boolean, lineage: ReadonlySet<string>,
): RecordEntry[] {
  const codex = readCodexRecord(record);
  if (codex.turnStart || codex.end) ordinals.userSeen = false;
  const key = `codex:${locator.providerSessionId}:${ordinals.turn}:${ordinals.item}`;
  const userMessage = ordinals.userMessage;
  ordinals.userMessage = null;
  if (userMessage && codex.completedInput) {
    return [{ key, event: { kind: 'message', role: 'user', messageId: userMessage, text: '', content: [], _meta: { guguNativeMessageId: codex.completedInput } } }];
  }
  if (rolledBackTurns(record) !== null) return [];
  // A turn's bounds let out what it held: it was no compaction's summary.
  const released = (codex.turnStart || codex.end) ? drainOutput(index, ordinals) : [];
  if (codex.turnStart || codex.end) ordinals.completedGroup++;
  const item = codex.item;
  const failedImages = `codex-failed-images:${ordinals.completedGroup}`;
  if (item?.kind === 'image_generation' && item.status === 'failed') index.put(failedImages, item.id);
  // A model-facing explanation can follow the native failure without a failure flag of its own.
  if (item?.kind === 'tool_result' && index.has(failedImages, item.callId)) item.failed = true;
  if (nativeChild && codex.turnStart) return [...released, { key, at: parseTimestamp(codex.timestamp), event: childState(locator.providerSessionId, 'in_progress') }];
  const peer = decodeCodexPeer(record, codex, key, index, lineage);
  if (peer) return peer;
  const completed = decodeCodexCompletion(codex, key, ordinals, index);
  if (completed) return completed;
  return decodeCodexItem(codex, key, ordinals, index, released, locator);
}

function decodeCodexCompletion(codex: CodexRecord, key: string, ordinals: Ordinals, index: RecordDiskIndex): RecordEntry[] | null {
  if (codex.completedOutput) {
    ordinals.outputItems = true;
    const own = releaseOutput(index, ordinals, codex.completedOutput);
    if (own.length > 0) return own;
    index.put(completedItems(ordinals), codex.completedOutput);
    return [];
  }
  if (codex.item?.kind === 'compaction') {
    const summary = drainOutput(index, ordinals).flatMap(entry => entry.event?.kind === 'message' ? [entry.event.text] : []).join('\n\n');
    const at = parseTimestamp(codex.timestamp);
    return [{ key, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction', compactionId: codex.item.id, status: 'completed', ...(summary ? { summary } : {}) } }];
  }
  return null;
}

function decodeCodexPeer(
  record: Record<string, unknown>, codex: CodexRecord, key: string, index: RecordDiskIndex, lineage: ReadonlySet<string>,
): RecordEntry[] | null {
  const item = codex.item;
  if (item?.kind === 'tool_call' && item.namespace === 'collaboration') {
    let input = item.input;
    if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = null; } }
    if (asRecord(input)) index.put(CALLS, item.id, input);
    return [];
  }
  if (item?.kind === 'tool_result' && index.has(CALLS, item.callId)) return [];
  if (item?.kind === 'subagent') return codexChildEntries(item, codex, key, index, lineage);
  const answer = finalAnswer(record, index);
  if (answer) return [{ key, at: parseTimestamp(codex.timestamp), event: {
    kind: 'subagent_done', parentRecord: true, toolCallId: answer.child.id, agentId: answer.child.id, status: 'completed', outputText: answer.text } }];
  return null;
}

function codexChildEntries(
  item: Extract<CodexRecordItem, { kind: 'subagent' }>, codex: CodexRecord,
  key: string, index: RecordDiskIndex, lineage: ReadonlySet<string>,
): RecordEntry[] {
  // Native peer activity may point back to this record or one of its ancestors.
  if (lineage.has(item.threadId)) return [];
  const input = index.get<Record<string, unknown>>(CALLS, item.id) ?? {};
  const existing = index.get<Child>(CHILDREN, item.threadId);
  const child = existing ?? {
    id: item.threadId, name: item.name, callId: item.id,
    ...(typeof input.message === 'string' ? { session: input.message } : {}),
    ...(typeof input.model === 'string' ? { model: input.model } : {}),
  };
  if (!existing) {
    index.put(CHILDREN, child.id, child);
    index.put(CHILD_NAMES, child.name, child.id);
  }
  const at = parseTimestamp(codex.timestamp);
  // The child's own record updates its card; the root's `completed` / `interrupted` activity is the row saying it
  // ended, in the root turn that was running when it did (a completed child's text arrives with its FINAL_ANSWER,
  // below). Codex notes no other ending in the parent's record: a child whose turn failed shows that on its card.
  const ended = item.activity === 'completed' ? 'completed' : item.activity === 'interrupted' ? 'stopped' : null;
  const done: RecordEntry[] = ended
    ? [{ key, at, event: { kind: 'subagent_done', parentRecord: true, toolCallId: child.id, agentId: child.id, status: ended } }] : [];
  if (existing) return done;
  return [{ key: `${key}#0`, at, event: {
    kind: 'subagent', toolCallId: child.id, subagentSessionId: child.id,
    ...(child.name ? { title: child.name } : {}),
    ...((child.session ?? child.name) ? { inputSummary: child.session ?? child.name } : {}),
    status: 'completed', parentToolCallId: null, canCancel: false, background: true,
    ...(child.model ? { model: child.model } : {}),
    ...(child.callId ? { agentToolUseId: child.callId } : {}),
    ...(child.session ? { rawInput: child.session } : {}),
  } }, ...done];
}

function decodeCodexItem(codex: CodexRecord, key: string, ordinals: Ordinals, index: RecordDiskIndex, released: RecordEntry[], locator: SessionRecordLocator): RecordEntry[] {
  const entry = decode(codex, key, locator);
  const event = entry?.event;
  const output = codex.item?.kind === 'thinking' || (codex.item?.kind === 'text' && codex.item.role === 'assistant') ? codex.item : null;
  if (entry && output?.id && ordinals.outputItems && !index.has(completedItems(ordinals), output.id)) {
    holdOutput(index, ordinals, output.id, entry);
    return released;
  }
  if (released.length > 0) return [...released, ...(entry ? [entry] : [])];
  if (entry && event?.kind === 'message' && event.role === 'user') return trackCodexInput(entry, event, ordinals);
  return entry ? [entry] : [];
}

function trackCodexInput(
  entry: RecordEntry, event: Extract<NormalizedEvent, { kind: 'message' }>, ordinals: Ordinals,
): RecordEntry[] {
  ordinals.userMessage = event.messageId;
  // Only task_started's leading input opens a turn; later inputs continue it.
  const steering = ordinals.turn > 0 && ordinals.userSeen;
  ordinals.userSeen = true;
  if (steering) return [{ key: entry.key, at: entry.at, event: { ...event, steering: true } }];
  // The leading input carries the point a revert steps back to: the turn's own id, which the Codex bridge puts
  // on the prompt's receipt once `turn/start` answers and reverts to before by.
  if (ordinals.turnId) return [{ key: entry.key, at: entry.at, event: { ...event, revertAnchor: ordinals.turnId } }];
  return [entry];
}

/** `num_turns` of a `thread_rolled_back` line, or null for any other line. */
function rolledBackTurns(record: Record<string, unknown>): number | null {
  const payload = asRecord(record.payload);
  return record.type === 'event_msg' && payload?.type === 'thread_rolled_back' && typeof payload.num_turns === 'number' ? payload.num_turns : null;
}

/**
 * Codex's thread history drops the last `count` turns still in it, the running one included; a turn is what a
 * `task_started` opened, kept even when empty (app-server `ThreadHistoryBuilder::handle_thread_rollback`). The rolled
 * back turns stay in the file: the rollback line hangs off the line before the first of them, which makes them an
 * abandoned branch (`record-tree.ts`). Undefined = nothing to take back.
 */
function rollBack(ordinals: Ordinals, count: number, index: RecordDiskIndex): string | undefined {
  if (count <= 0 || ordinals.threadTurns === 0) return undefined;
  const kept = Math.max(0, Math.trunc(ordinals.threadTurns - count));
  const parent = index.get<string>(THREAD_TURNS, String(kept + 1));
  if (parent === undefined) throw new Error('Missing Codex rollback anchor');
  ordinals.threadTurns = kept;
  return parent;
}

/** A child's final answer, which Codex hands to its parent as an `agent_message` in the parent's record:
 * `Message Type: FINAL_ANSWER` … `Payload:` and the child's reply. */
function finalAnswer(record: Record<string, unknown>, index: RecordDiskIndex): { child: Child; text: string } | null {
  const payload = asRecord(record.payload);
  if (record.type !== 'response_item' || payload?.type !== 'agent_message' || typeof payload.author !== 'string') return null;
  // A path names one live agent at a time (Codex refuses a second live one), so the latest child with it is the sender.
  const childId = index.get<string>(CHILD_NAMES, payload.author);
  const child = childId === undefined ? undefined : index.get<Child>(CHILDREN, childId);
  if (!child || !Array.isArray(payload.content)) return null;
  const text = payload.content.map((part: unknown) => asRecord(part)?.text).filter((part): part is string => typeof part === 'string').join('');
  const reply = /^Message Type: FINAL_ANSWER\n[\s\S]*?\nPayload:\n([\s\S]*)$/.exec(text)?.[1];
  return reply === undefined ? null : { child, text: reply };
}

/** The tool result one Codex rollout line holds, decoded as the source decodes it (`readToolOutput`). */
export function codexToolOutputs(line: Record<string, unknown>, locator: SessionRecordLocator): NormalizedEvent[] {
  const event = decode(readCodexRecord(line), '', locator)?.event;
  return event?.kind === 'tool_update' ? [event] : [];
}

function decode(record: CodexRecord, key: string, locator: SessionRecordLocator): RecordEntry | null {
  const at = parseTimestamp(record.timestamp);
  if (record.end) {
    return boundaryEntry(
      key,
      at,
      record.end === 'aborted'
        ? { kind: 'turn_aborted' }
        : record.end === 'failed'
          ? failedBoundary(record.failure)
          : { kind: 'turn_end', stopReason: 'end_turn' }
    );
  }
  if (!record.item) return null;
  // Codex's own id for a reply or a reasoning: the item it completes it as, which the app-server streams it under.
  const own = record.item.kind === 'thinking' || (record.item.kind === 'text' && record.item.role === 'assistant') ? record.item.id : undefined;
  return { key, ...(at !== undefined ? { at } : {}), event: toEvent(record.item, own ?? key, locator) };
}

// ─── 定位 ────────────────────────────────────────────────────────────────────

/**
 * Find the newest rollout, including `-<threadId>_<segmentId>.jsonl` continuations across date directories.
 *
 * 日期目录并发下钻的做法照抄 `packages/core/src/local/agent/transcriptInventory.ts`：
 * 串行递归光 readdir 就要几秒，那是"打开会话"这件事最大的一块墙钟。
 */
export async function resolveRolloutFile(locator: SessionRecordLocator, snapshot: boolean): Promise<string> {
  const roots = threadRoots(locator);
  const suffix = `-${locator.providerSessionId}.jsonl`;
  // Prefer the live file across all roots. Only a historical read may open an archive.
  for (const extension of snapshot ? ['.jsonl', '.jsonl.zst'] : ['.jsonl']) {
    let newest: string | null = null;
    for (const root of roots) {
      const hit = await findRollout(root, name => {
        if (!name.endsWith(extension)) return false;
        const stem = name.slice(0, -extension.length);
        return stem.endsWith(`-${locator.providerSessionId}`) || stem.endsWith(`_${locator.providerSessionId}`)
          || stem.includes(`-${locator.providerSessionId}_`);
      });
      if (hit && (!newest || basename(hit) > basename(newest))) newest = hit;
    }
    if (newest) return newest;
  }
  throw new SessionRecordNotFoundError(
    `找不到 codex rollout 记录：threadId=${locator.providerSessionId}`,
    roots.map((root) => join(root, '**', `rollout-*${suffix.replace('.jsonl', '*.jsonl')}`))
  );
}

/** A native receipt fixes the store; the thread may acquire a newer segment or a compressed file there. */
function threadRoots(locator: SessionRecordLocator): string[] {
  return locator.recordPath === undefined ? locator.roots : [codexRolloutRoot(codexRolloutPath(locator.providerSessionId, locator.recordPath))];
}

/**
 * The rollout a live read follows. One that is nowhere is not written yet (a new thread before its first input); one
 * that is only an archive was written and is not followed, which stays the failure it was.
 */
async function resolveLiveRollout(locator: SessionRecordLocator): Promise<string> {
  try {
    return await resolveRolloutFile(locator, false);
  } catch (error) {
    if (!(error instanceof SessionRecordNotFoundError)) throw error;
    if (await resolveRolloutFile(locator, true).then(() => true, () => false)) throw error;
    throw new SessionRecordNotWrittenError(error.message, error.searched);
  }
}

type RolloutPrefix = { path: string; endByteOffset: number };

/** Each history_base names one physical file; its ordinal is chain-global, its byte cutoff is file-local. */
async function rolloutPrefixes(locator: SessionRecordLocator, tail: string): Promise<RolloutPrefix[]> {
  const prefixes: RolloutPrefix[] = [];
  const seen = new Set<string>();
  for (let path = tail; ;) {
    if (seen.has(path)) throw new Error('Cyclic Codex history_base chain');
    seen.add(path);
    const base = await historyBase(path);
    if (!base) return prefixes.reverse();
    let parent: string | null = null;
    for (const root of locator.roots) {
      parent = await findRollout(root, name => name.endsWith(`-${base.threadId}.jsonl`) || name.endsWith(`_${base.threadId}.jsonl`));
      if (parent) break;
    }
    if (!parent) throw new SessionRecordNotFoundError(`Missing Codex history_base: ${base.threadId}`, locator.roots);
    prefixes.push({ path: parent, endByteOffset: base.endByteOffset });
    path = parent;
  }
}

/**
 * Only the first record is metadata. Never scan the rollout looking for a history_base. A segment
 * (`-<thread>_<segment>.jsonl`) continues its thread; a fork's own rollout, plainly named, continues its parent
 * (`forked_from_id`, history_base up to the fork point).
 */
async function historyBase(path: string): Promise<{ threadId: string; endByteOffset: number } | null> {
  if (path.endsWith('.zst')) {
    // Archives are read whole, unopened here; a compressed segment cannot be.
    if (basename(path).includes('_')) throw new Error('Compressed Codex history segments are not supported');
    return null;
  }
  const source = await openWindowByteSource(path);
  try {
    // Match the inventory's metadata-head bound; base_instructions can make this first line much larger than a page.
    const bytes = new Uint8Array(Math.min(1024 * 1024, (await source.snapshot()).size));
    let used = 0;
    while (used < bytes.length) {
      const got = await source.read(bytes, used, bytes.length - used, used);
      if (!got) break;
      used += got;
    }
    const end = bytes.subarray(0, used).indexOf(10);
    if (end < 0) {
      // Creation comes before the first write: a first line still being written is a record not written yet.
      if (used < 1024 * 1024) throw new SessionRecordNotWrittenError(`Codex rollout has no complete first line yet: ${path}`, [path]);
      throw new Error('Oversized Codex segment session_meta');
    }
    let record: Record<string, unknown> | null;
    try { record = asRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)))); }
    catch { throw new Error('Invalid Codex segment session_meta'); }
    const payload = asRecord(record?.payload);
    if (record?.type !== 'session_meta' || payload?.history_base == null) return null;
    const base = asRecord(payload.history_base);
    if (!base || typeof base.thread_id !== 'string' || !base.thread_id
      || !Number.isSafeInteger(base.end_byte_offset) || (base.end_byte_offset as number) < 0
      || !Number.isSafeInteger(base.end_ordinal_exclusive) || (base.end_ordinal_exclusive as number) < 0) {
      throw new Error('Invalid Codex history_base');
    }
    return { threadId: base.thread_id, endByteOffset: base.end_byte_offset as number };
  } finally { await source.close(); }
}

async function findRollout(root: string, matches: (name: string) => boolean): Promise<string | null> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null; // 这一家没装 / 根目录不在，不是错误
  }
  const subdirs: string[] = [];
  let found: string | null = null;
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) subdirs.push(path);
    else if (entry.isFile() && entry.name.startsWith('rollout-') && matches(entry.name)
      && (!found || entry.name > basename(found))) found = path;
  }

  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(DIR_CONCURRENCY, subdirs.length) }, async () => {
      while (cursor < subdirs.length) {
        const nested = await findRollout(subdirs[cursor++], matches);
        if (nested && (!found || basename(nested) > basename(found))) found = nested;
      }
    })
  );
  return found;
}

// ─── 映射 ────────────────────────────────────────────────────────────────────
// 一行记录是什么意思由 core 的 `readCodexRecord` 读（导入清单读的是同一份）；这里只解码成领域事件。

function toEvent(item: CodexRecordItem, messageId: string, locator: SessionRecordLocator): NormalizedEvent {
  switch (item.kind) {
    case 'text':
      return item.text ? { kind: 'message', role: item.role, messageId, text: item.text } : { kind: 'ignored' };
    case 'thinking':
      return item.text ? { kind: 'thinking', messageId, text: item.text } : { kind: 'ignored' };
    case 'subagent':
      throw new Error('Codex subagent activity must be decoded with its source state');
    case 'compaction':
      return { kind: 'compaction', compactionId: item.id, status: 'completed' };
    case 'file_change':
      return { ...toolCallResult(item.id, item.failed ? 'failed' : 'completed', { contentBlocks: codexFilePatches(item) }), title: 'apply_patch', toolKind: 'edit' };
    case 'tool_call':
      return toolCallStart(item.id, item.name, codexToolKind(item.name), item.input);
    case 'image_generation': {
      const image = item.status === 'completed' && codexGeneratedImage(item.result, item.savedPath,
        threadRoots(locator).filter(root => basename(root) === 'sessions').map(dirname), locator.providerSessionId, item.id);
      return { ...toolCallResult(item.id, item.status, image ? { images: [image] } : {}), title: CODEX_IMAGE_TOOL, toolKind: 'other' };
    }
    case 'mcp_call': {
      // Read as the live bridge reads the same app-server item (codexMcpCall): a send's receipt is its text, and the task
      // page draws the sent message from it once the turn is read back from the record.
      const { name, rawInput, rawOutput, blocks } = codexMcpCall(item.call);
      const texts = blocks.flatMap((block) => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []);
      const images = blocks.flatMap((block) => block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string'
        ? [{ mimeType: block.mimeType, data: block.data }] : []);
      return {
        ...toolCallResult(item.id, item.failed ? 'failed' : 'completed', {
          ...(texts.length ? { text: texts.join('\n') } : {}), images, rawInput, ...(rawOutput !== undefined ? { rawOutput } : {}),
        }),
        title: name, toolKind: 'other',
      };
    }
    case 'tool_result': {
      const text = typeof item.output === 'string' ? item.output : null;
      // An MCP tool's result is recorded as input items (`input_text`, `input_image`): its text and pictures go as ACP
      // content blocks, as the live ACP stream has them (148 10-14) — the card reads them there.
      const blocks = Array.isArray(item.output) ? item.output.flatMap(codexResultBlock) : [];
      // The output is held once: a result whose every item became a block is not kept again as rawOutput (6 MB of
      // pictures stored twice, review 10f3ea946c); one with an item no block carries stays disclosed whole, as the
      // claude source does (#6020).
      const carried = Array.isArray(item.output) && blocks.length > 0 && blocks.length === item.output.length;
      const texts = blocks.filter((block) => block.type === 'text').map((block) => block.text);
      return toolCallResult(item.callId, item.failed ? 'failed' : 'completed', {
        ...(text !== null ? { text } : texts.length ? { text: texts.join('\n') } : {}),
        images: blocks.filter((block) => block.type === 'image'),
        ...(item.output !== undefined && text === null && !carried ? { rawOutput: item.output } : {}),
      });
    }
  }
}

/** One recorded input item of a tool's result as an ACP content block: its text, or its picture (a `data:` URL). */
function codexResultBlock(item: unknown): Array<{ type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }> {
  const record = asRecord(item);
  if (record?.type === 'input_text' && typeof record.text === 'string') return [{ type: 'text', text: record.text }];
  const url = record?.type === 'input_image' && typeof record.image_url === 'string' ? record.image_url : '';
  const picture = /^data:([^;,]+);base64,(.+)$/.exec(url);
  return picture ? [{ type: 'image', mimeType: picture[1], data: picture[2] }] : [];
}

/** codex 的工具名 → ACP ToolKind。名单外一律 'other'，理由同 claude 侧。 */
const codexToolKind = toolKindTable({ execute: ['shell', 'local_shell', 'exec_command'], edit: ['apply_patch', 'write_file'], read: ['read_file'], fetch: ['web_search', 'web_fetch'] });
