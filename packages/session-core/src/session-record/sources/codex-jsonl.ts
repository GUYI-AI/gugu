import { codexReplyText } from '@gugu/core/shared/reasoningText.mjs';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { codexRolloutPath, codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';

import { codexFilePatches } from '../../acp/transport/codex-file-patches';
import { CODEX_IMAGE_TOOL, codexGeneratedImage } from '../../acp/transport/codex-generated-image';
import { codexViewedImage } from '../../acp/transport/codex-viewed-image';
import { codexMcpCall } from '../../acp/transport/codex-mcp-call';
import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import { readCodexRecord, type CodexRecord, type CodexRecordItem } from '@gugu/core/local/agent/transcriptSources/codex';

import type { RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import { createJsonlTailSource } from './jsonl-tail-source';
import { CodexRecordEvents } from './codex-record-events';
import { RECORD_START, type RecordNode } from './record-tree';
import { openWindowByteSource } from '../window-cache/file-source';
import { childState, withSubagentSources } from './subagent-sources';
import {
  SessionRecordNotFoundError,
  SessionRecordFirstLinePendingError,
  SessionRecordNotWrittenError,
  asRecord,
  boundaryEntry,
  parseTimestamp,
  type SessionRecordSourceOptions,
  toolCallResult,
  toolCallStart,
  toolKindTable,
  failedBoundary,
  warnOf,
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
  turn: number; item: number; userSeen: boolean; calls: Record<string, Record<string, unknown>>; children: Record<string, Child>;
  /** The previous line on the chain, and the turns still in the thread: each turn's first line and the line before it. */
  last: string; turns: Array<{ id: string; parent: string }>;
  /** The running turn's own id (`task_started.turn_id`), null when its line has none. */
  turnId: string | null;
  failedImageCalls: readonly string[];
  /**
   * @@@codex-output-items - Codex's history is the items it completes in a turn (`item_completed` `AgentMessage` /
   * `Reasoning`), each written just before the model output it names. A record that writes them (`outputItems`) shows
   * only the outputs Codex completed: one with no item (the handoff summary a `/compact` turn writes) is `held` until
   * its turn says what it is: a completed compaction takes it as its summary; anything else lets it out at the turn's end.
   */
  outputItems: boolean; completed: string[]; held: Array<{ id: string; entry: RecordEntry }>;
  /**
   * @@@codex-user-item - The person's message last read, until Codex says its id for it: Codex records the prompt
   * (`response_item`) and on the next line completes it as a `UserMessage` item, whose id is the one the app-server gives
   * the live message and its receipt. That line gives the message the id (`guguNativeMessageId`), as the runtime's has.
   */
  userMessage: string | null;
  /**
   * @@@codex-exec-wrapper - Code mode's `exec` calls, whose code runs the tools: Codex completes each tool its code ran
   * as an item of its own (`command`, `image_view`, `mcp_call`, …), which the app-server shows live under that item's
   * id, and shows no row for the call around them. The record reads it the same way: the call and its output are left
   * out, the items it ran are the rows.
   */
  wrappers: readonly string[];
};

const initialOrdinals = (): Ordinals => ({ turn: 0, item: -1, userSeen: false, calls: {}, children: {}, last: RECORD_START, turns: [], turnId: null,
  outputItems: false, completed: [], held: [], userMessage: null, failedImageCalls: [], wrappers: [] });

export function createCodexJsonlSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions, nativeChild = false, ancestors: ReadonlySet<string> = new Set()): SessionRecordSource {
  const lineage = new Set(ancestors);
  lineage.add(locator.providerSessionId);
  const root = createJsonlTailSource<Ordinals>(locator, { ...options, tailDriver: 'external' }, {
    name: 'codex',
    // Which number a change bumps: `turn-fold.ts` @@@version-knobs.
    // 11: a fork reads its parent's prefix (history_base in a plainly named rollout); state saved before that never did.
    // 12: outputs are held until Codex completes them as items (`@@@codex-output-items`).
    // 13: messages carry Codex's own item ids (`@@@codex-user-item`).
    // 14: a native image generation keeps its original slot and explicit terminal status.
    // 15: replay pre-projection archives rather than reusing stored raw reply text.
    // 16: commands and viewed pictures are rows of their own, code mode's `exec` call none (`@@@codex-exec-wrapper`).
    resumeVersion: 16,
    resolve: () => options?.readMode === 'snapshot' || nativeChild ? resolveRolloutFile(locator, options?.readMode === 'snapshot') : resolveLiveRollout(locator),
    watch: (failed) => new CodexRecordEvents({ ...locator, roots: threadRoots(locator) }, failed, warnOf(options)),
    continuesElsewhere: true,
    // A child's record is named by a line already written in its parent's: one that is missing is a failure. A read to
    // now that stops (`tailDriver: 'external'`, the index's fold) waits for nothing: a rollout that is nowhere is missing
    // there, and its fold says so (folds without it, or fails as not found) instead of writing no checkpoint, every time.
    // This reads the caller's `tailDriver` as "not live": `foldSources` (desktop `fold.ts`) passes it for exactly the
    // folds that are not live, and this source passes `external` on to its own reader whatever the caller said.
    ...(nativeChild || options?.tailDriver === 'external' ? {} : { awaitsRecord: true as const }),
    prefixes: (path) => rolloutPrefixes(locator, path),
    initial: () => initialOrdinals(),
    node: codexRecordNode,
    decode: (record, ordinals) => decodeCodexLine(record, ordinals, locator, nativeChild, lineage),
  });
  return withSubagentSources(
    root,
    (id) => createCodexJsonlSource({ ...locator, recordPath: undefined, providerSessionId: id }, options, true, lineage),
    () => createCodexJsonlSource(locator, options, nativeChild, ancestors),
    options,
  );
}

function codexRecordNode(record: Record<string, unknown>, ordinals: Ordinals): RecordNode {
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
    const back = rollBack(ordinals, rollback);
    return { id, parent: back === undefined ? parent : back, kind: 'rewind' };
  }
  if (!codex.turnStart) return { id, parent, kind: 'line' };
  ordinals.turns = [...ordinals.turns, { id, parent }];
  const turnId = asRecord(record.payload)?.turn_id;
  ordinals.turnId = typeof turnId === 'string' && turnId ? turnId : null;
  return { id, parent, kind: 'prompt' };
}

function decodeCodexLine(
  record: Record<string, unknown>, ordinals: Ordinals, locator: SessionRecordLocator,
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
  const released = (codex.turnStart || codex.end) ? ordinals.held.map((held) => held.entry) : [];
  if (codex.turnStart || codex.end) {
    ordinals.held = [];
    ordinals.completed = [];
    ordinals.failedImageCalls = [];
    ordinals.wrappers = [];
  }
  if (codex.item && !noteToolItem(codex.item, ordinals)) return released;
  if (nativeChild && codex.turnStart) return [...released, { key, at: parseTimestamp(codex.timestamp), event: childState(locator.providerSessionId, 'in_progress') }];
  const peer = decodeCodexPeer(record, codex, key, ordinals, lineage);
  if (peer) return peer;
  const completed = decodeCodexCompletion(codex, key, ordinals);
  if (completed) return completed;
  return decodeCodexItem(codex, key, ordinals, released, locator);
}

/**
 * What a tool line tells of the calls around it; false: it is no row, being code mode's `exec` call or its output
 * (`@@@codex-exec-wrapper`).
 */
function noteToolItem(item: CodexRecordItem, ordinals: Ordinals): boolean {
  if (item.kind === 'tool_call' && item.wrapper) {
    ordinals.wrappers = [...ordinals.wrappers, item.id];
    return false;
  }
  if (item.kind === 'image_generation' && item.status === 'failed') ordinals.failedImageCalls = [...ordinals.failedImageCalls, item.id];
  if (item.kind !== 'tool_result') return true;
  if (ordinals.wrappers.includes(item.callId)) {
    ordinals.wrappers = ordinals.wrappers.filter((id) => id !== item.callId);
    return false;
  }
  // A model-facing explanation can follow the native failure without a failure flag of its own.
  if (ordinals.failedImageCalls.includes(item.callId)) item.failed = true;
  return true;
}

function decodeCodexCompletion(codex: CodexRecord, key: string, ordinals: Ordinals): RecordEntry[] | null {
  if (codex.completedOutput) {
    ordinals.outputItems = true;
    const own = ordinals.held.filter((held) => held.id === codex.completedOutput);
    if (own.length > 0) {
      ordinals.held = ordinals.held.filter((held) => held.id !== codex.completedOutput);
      return own.map((held) => held.entry);
    }
    ordinals.completed = [...ordinals.completed, codex.completedOutput];
    return [];
  }
  if (codex.item?.kind === 'compaction') {
    const summary = ordinals.held.flatMap((held) => held.entry.event?.kind === 'message' ? [held.entry.event.text] : []).join('\n\n');
    ordinals.held = [];
    const at = parseTimestamp(codex.timestamp);
    return [{ key, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction', compactionId: codex.item.id, status: 'completed', ...(summary ? { summary } : {}) } }];
  }
  return null;
}

function decodeCodexPeer(
  record: Record<string, unknown>, codex: CodexRecord, key: string, ordinals: Ordinals, lineage: ReadonlySet<string>,
): RecordEntry[] | null {
  const item = codex.item;
  if (item?.kind === 'tool_call' && item.namespace === 'collaboration') {
    let input = item.input;
    if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = null; } }
    if (asRecord(input)) ordinals.calls = { ...ordinals.calls, [item.id]: { ...asRecord(input), name: item.name } };
    return [];
  }
  if (item?.kind === 'tool_result' && ordinals.calls[item.callId]) return [];
  if (item?.kind === 'subagent') return codexChildEntries(item, codex, key, ordinals, lineage);
  const answer = finalAnswer(record, ordinals.children);
  if (answer) return [{ key, at: parseTimestamp(codex.timestamp), event: {
    kind: 'subagent_done', parentRecord: true, toolCallId: answer.child.id, agentId: answer.child.id, status: 'completed', outputText: answer.text } }];
  return null;
}

function codexChildEntries(
  item: Extract<CodexRecordItem, { kind: 'subagent' }>, codex: CodexRecord,
  key: string, ordinals: Ordinals, lineage: ReadonlySet<string>,
): RecordEntry[] {
  // Native peer activity may point back to this record or one of its ancestors.
  if (lineage.has(item.threadId)) return [];
  const input = ordinals.calls[item.id] ?? {};
  const child = ordinals.children[item.threadId] ?? {
    id: item.threadId, name: item.name, callId: item.id,
    ...(typeof input.message === 'string' ? { session: input.message } : {}),
    ...(typeof input.model === 'string' ? { model: input.model } : {}),
  };
  const first = !ordinals.children[item.threadId];
  ordinals.children = { ...ordinals.children, [item.threadId]: child };
  const at = parseTimestamp(codex.timestamp);
  // The child's own record updates its card; the root's `completed` / `interrupted` activity is the row saying it
  // ended, in the root turn that was running when it did (a completed child's text arrives with its FINAL_ANSWER,
  // below). Codex notes no other ending in the parent's record: a child whose turn failed shows that on its card.
  const ended = item.activity === 'completed' ? 'completed' : item.activity === 'interrupted' ? 'stopped' : null;
  const done: RecordEntry[] = ended
    ? [{ key, at, event: { kind: 'subagent_done', parentRecord: true, toolCallId: child.id, agentId: child.id, status: ended } }] : [];
  if (!first) return done;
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

function decodeCodexItem(codex: CodexRecord, key: string, ordinals: Ordinals, released: RecordEntry[], locator: SessionRecordLocator): RecordEntry[] {
  const entry = decode(codex, key, locator);
  const event = entry?.event;
  const output = codex.item?.kind === 'thinking' || (codex.item?.kind === 'text' && codex.item.role === 'assistant') ? codex.item : null;
  if (entry && output?.id && ordinals.outputItems && !ordinals.completed.includes(output.id)) {
    ordinals.held = [...ordinals.held, { id: output.id, entry }];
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
function rollBack(ordinals: Ordinals, count: number): string | undefined {
  if (count <= 0 || ordinals.turns.length === 0) return undefined;
  const kept = ordinals.turns.slice(0, Math.max(0, ordinals.turns.length - count));
  const first = ordinals.turns[kept.length]!;
  ordinals.turns = kept;
  return first.parent;
}

/** A child's final answer, which Codex hands to its parent as an `agent_message` in the parent's record:
 * `Message Type: FINAL_ANSWER` … `Payload:` and the child's reply. */
function finalAnswer(record: Record<string, unknown>, children: Record<string, Child>): { child: Child; text: string } | null {
  const payload = asRecord(record.payload);
  if (record.type !== 'response_item' || payload?.type !== 'agent_message' || typeof payload.author !== 'string') return null;
  // A path names one live agent at a time (Codex refuses a second live one), so the latest child with it is the sender.
  const child = Object.values(children).findLast((candidate) => candidate.name === payload.author);
  if (!child || !Array.isArray(payload.content)) return null;
  const text = payload.content.map((part: unknown) => asRecord(part)?.text).filter((part): part is string => typeof part === 'string').join('');
  const reply = /^Message Type: FINAL_ANSWER\n[\s\S]*?\nPayload:\n([\s\S]*)$/.exec(text)?.[1];
  return reply === undefined ? null : { child, text: codexReplyText(reply) };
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
export async function rolloutPrefixes(locator: SessionRecordLocator, tail: string): Promise<RolloutPrefix[]> {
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
      // Creation comes before the first write: a first line still being written is a record there and not readable yet.
      if (used < 1024 * 1024) throw new SessionRecordFirstLinePendingError(`Codex rollout has no complete first line yet: ${path}`, path);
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
    case 'command':
    case 'image_view':
      return nativeToolEvent(item);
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
      // Codex heads that result with an item of its own, "Wall time: … seconds\nOutput:": its framing for the model, not the
      // tool's answer. It is left out here, once, so the answer reads as the tool gave it (a file_put's link, #4854).
      const output = Array.isArray(item.output) ? item.output.filter((entry, index) => index > 0 || !codexFrame.test(String(asRecord(entry)?.text ?? ''))) : item.output;
      const blocks = Array.isArray(output) ? output.flatMap(codexResultBlock) : [];
      // The output is held once: a result whose every item became a block is not kept again as rawOutput (6 MB of
      // pictures stored twice, review 10f3ea946c); one with an item no block carries stays disclosed whole, as the
      // claude source does (#6020).
      const carried = Array.isArray(output) && blocks.length > 0 && blocks.length === output.length;
      const texts = blocks.filter((block) => block.type === 'text').map((block) => block.text);
      return toolCallResult(item.callId, item.failed ? 'failed' : 'completed', {
        ...(text !== null ? { text } : texts.length ? { text: texts.join('\n') } : {}),
        images: blocks.filter((block) => block.type === 'image'),
        ...(output !== undefined && text === null && !carried ? { rawOutput: output } : {}),
      });
    }
  }
}

/** A tool Codex completed as an item, drawn as the live bridge draws the same app-server item. */
function nativeToolEvent(item: Extract<CodexRecordItem, { kind: 'command' | 'image_view' }>): NormalizedEvent {
  if (item.kind === 'command') {
    // `commandExecutionTool`: the output as the terminal showed it.
    return { ...toolCallResult(item.id, item.failed ? 'failed' : 'completed', { text: item.output, rawInput: item.input }), title: item.command || 'Command', toolKind: 'execute' };
  }
  // `imageViewTool`: the picture read from the file the item names.
  const { path, image } = codexViewedImage(item.path);
  return { ...toolCallResult(item.id, 'completed', { rawInput: { path }, ...(image ? { images: [image] } : {}) }), title: 'View image', toolKind: 'read', locations: [{ path }] };
}

/** Codex's own first item of an MCP tool's recorded result (see `tool_result`). */
const codexFrame = /^Wall time: [\d.]+ seconds\nOutput:$/;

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
