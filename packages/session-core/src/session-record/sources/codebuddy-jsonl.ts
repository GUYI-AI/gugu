import { join } from 'node:path';

import type { NormalizedEvent } from '../../acp/reducer/normalized-event';

import type { RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import { findUnder } from './find-file';
import {
  SessionRecordNotFoundError,
  asRecord,
  boundaryEntry,
  parseTimestamp,
  type SessionRecordSourceOptions,
  toolCallResult,
  toolCallStart,
  toolKindTable
} from './shared';
import { createTreeJsonlSource, type TreeNode } from './tree-jsonl';

/** The error CodeBuddy 2.187.0 records on the line it writes for a stopped turn. */
const INTERRUPTED = 'Interrupted by user';

/**
 * CodeBuddy Code 的会话记录(2.179.3 实测):`<根>/projects/<工作目录改写>/<会话 id>.jsonl`,每行一条，
 * 形状是 OpenAI Agents 的 run item(`message` / `reasoning` / `function_call` / `function_call_result`),
 * 经 `id` / `parentId` 连成一条链。`session-meta`、`file-history-snapshot`、`ai-title`、`summary`、
 * `turn-metrics` 不是对话内容，也不在链上。
 */
export function createCodebuddyJsonlSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions): SessionRecordSource {
  return createTreeJsonlSource(locator, options, () => resolveSessionFile(locator), {
    name: 'codebuddy',
    toNode: (raw) =>
      typeof raw.id === 'string' && typeof raw.type === 'string' && CONVERSATION_TYPES.has(raw.type)
        ? { id: raw.id, parentId: typeof raw.parentId === 'string' ? raw.parentId : null, raw }
        : null,
    kind: (node) => node.raw.type === FORK_NOTICE ? 'rewind'
      : node.raw.type === 'message' && node.raw.role === 'user' && (isRealUserMessage(node.raw) || compactCommand(node.raw) !== null) ? 'prompt' : 'line',
    decode
  });
}

/**
 * A rollback (`_codebuddy.ai/session/rollback`, 2.184.0) appends one `resend-fork-notice` whose `parentId` is the point kept
 * (none = back to the start) and moves the lane tip there; later items hang off it. It is a node with no content that
 * forks by itself (`record-tree.ts`), so the rolled-back tail is dropped at once instead of after the next prompt.
 */
const FORK_NOTICE = 'resend-fork-notice';
const CONVERSATION_TYPES = new Set(['message', 'reasoning', 'function_call', 'function_call_result', FORK_NOTICE]);

// ─── 定位 ────────────────────────────────────────────────────────────────────

/** 工作目录改写(`/` 换成 `-`)宿主不重算：按会话 id 在每个项目目录里找就是唯一的。 */
async function resolveSessionFile(locator: SessionRecordLocator): Promise<string> {
  const name = `${locator.providerSessionId}.jsonl`;
  const hit = await findUnder(locator.roots, '', name);
  if (hit) return hit;
  throw new SessionRecordNotFoundError(
    `找不到 codebuddy 会话记录：sessionId=${locator.providerSessionId}`,
    locator.roots.map((root) => join(root, '*', name))
  );
}

// ─── 映射 ────────────────────────────────────────────────────────────────────

function decode(node: TreeNode): RecordEntry[] {
  const record = node.raw;
  if (record.type === FORK_NOTICE) return [];
  const at = parseTimestamp(record.timestamp);
  const stamp = at !== undefined ? { at } : {};
  const key = (index: number) => `codebuddy:${node.id}#${index}`;
  const entries = (events: NormalizedEvent[]): RecordEntry[] =>
    events.map((event, index) => ({ key: key(index), ...stamp, event }));

  if (record.type === 'message' && record.role === 'user') {
    // A compaction (`recordCompactionBoundary`; 2.188.0 record): a user item with `providerData.isCompacted`, its
    // `compactionId` and `compactionKind`, the summary as its text and `contextTokens` (the context after it). Lines of
    // one compaction share the id. A manual one is the whole of the person's `/compact` turn, so it ends that turn.
    const data = asRecord(record.providerData);
    if (data?.isCompacted === true && data.injectedHistory !== true) {
      // CodeBuddy wraps the summary it keeps in `<cb_summary>…</cb_summary>`, its own markup for the model.
      const text = texts(record.content, 'input_text').join('\n').trim();
      const summary = /^<cb_summary>[\s\S]*<\/cb_summary>$/.test(text) ? text.slice('<cb_summary>'.length, -'</cb_summary>'.length).trim() : text;
      const after = typeof data.contextTokens === 'number' && Number.isFinite(data.contextTokens) && data.contextTokens >= 0 ? data.contextTokens : undefined;
      const out = entries([{ kind: 'compaction',
        compactionId: typeof data.compactionId === 'string' && data.compactionId ? data.compactionId : node.id,
        status: 'completed',
        ...(typeof data.compactionKind === 'string' ? { trigger: data.compactionKind === 'manual' ? 'manual' as const : 'automatic' as const } : {}),
        ...(after !== undefined ? { postTokens: after } : {}),
        ...(summary ? { summary } : {}) }]);
      if (data.compactionKind === 'manual') out.push(boundaryEntry(`codebuddy:${node.id}`, at, { kind: 'turn_end', stopReason: 'end_turn' }));
      return out;
    }
    // The person's `/compact`: CodeBuddy records the command as a user line it does not run (`skipRun`).
    const command = compactCommand(record);
    if (command !== null) return entries([{ kind: 'message', role: 'user', messageId: node.id, text: command }]);
    if (!isRealUserMessage(record)) return [];
    // One prompt is one message: the blocks it was sent as, joined by line as the host's receipt joins them
    // (`nativePromptText`), so the receipt reads it back as the person sent it.
    const text = texts(record.content, 'input_text').filter(isPersonText).join('\n');
    // A prompt rolls back to its own record id: the `userMessageId` its live answer gave (`codebuddyRevert`).
    return text ? entries([{ kind: 'message', role: 'user', messageId: node.id, text, revertAnchor: node.id }]) : [];
  }

  if (record.type === 'message' && record.role === 'assistant') {
    // CodeBuddy's own line for how a turn ended (not run): "Interrupted by user" for a stop, else the error it hit
    // (an empty model stream, a 401). It is the turn's end, not the agent's words; an error keeps its text as detail.
    const data = asRecord(record.providerData);
    if (data?.skipRun === true) {
      const failure = asRecord(data.error)?.message;
      return [boundaryEntry(`codebuddy:${node.id}`, at, typeof failure === 'string' && failure && failure !== INTERRUPTED
        ? { kind: 'turn_failed', detail: failure }
        : { kind: 'turn_aborted' })];
    }
    const out = entries(texts(record.content, 'output_text')
      .map((text) => ({ kind: 'message', role: 'assistant', messageId: node.id, text })));
    // 一轮的收尾:一步(一次模型应答)的最后一条带着这一步的 `message.usage`;最后一条是正文而不是
    // `function_call` ⇒ 这一步没有工具要跑，这一轮到此为止。同一步里先说话再调工具时，正文那条不带 usage。
    if (asRecord(record.message)?.usage) {
      const step = asRecord(record.providerData)?.messageId;
      out.push(boundaryEntry(`codebuddy:${node.id}`, at, {
        kind: 'turn_end', stopReason: 'end_turn', ...(typeof step === 'string' ? { messageId: step } : {})
      }));
    }
    return out;
  }

  if (record.type === 'reasoning') {
    const raw = texts(record.rawContent, 'reasoning_text');
    return entries((raw.length > 0 ? raw : texts(record.content, 'summary_text'))
      .map((text) => ({ kind: 'thinking', messageId: node.id, text })));
  }

  if (record.type === 'function_call' && typeof record.callId === 'string') {
    const name = typeof record.name === 'string' ? record.name : 'tool';
    return entries([toolCallStart(record.callId, name, codebuddyToolKind(name), parseArguments(record.arguments))]);
  }

  if (record.type === 'function_call_result' && typeof record.callId === 'string') {
    const text = outputText(record.output);
    return entries([toolCallResult(record.callId, record.status === 'completed' ? 'completed' : 'failed',
      text !== null ? { text } : { rawOutput: record.output })]);
  }
  return [];
}

/**
 * CodeBuddy 自己替人塞的用户行不当人说的话(它自己读历史时同一个判法,`isRealUserMessageItem`):
 * 跳过不跑的、压缩出来的、队友转来的。
 */
function isRealUserMessage(record: Record<string, unknown>): boolean {
  const data = asRecord(record.providerData);
  return !data?.skipRun && data?.isCompactInternal !== true && data?.isCompacted !== true && data?.isSummary !== true
    && typeof data?.compactType !== 'string' && data?.isMeta !== true && typeof asRecord(data?.teammateMessage)?.from !== 'string';
}

/** The person's `/compact` line (2.188.0): a user message CodeBuddy keeps but does not run, whose text is the command. */
function compactCommand(record: Record<string, unknown>): string | null {
  if (record.type !== 'message' || record.role !== 'user' || asRecord(record.providerData)?.skipRun !== true) return null;
  const text = texts(record.content, 'input_text').join('\n').trim();
  return /^\/compact(\s|$)/.test(text) ? text : null;
}

/**
 * 首轮输入里 CodeBuddy 自己插的 `<system-reminder>` 不是人说的(咕咕的会话级背景由 `markTurn` 去掉)。
 * 收到图片块时它把图存到本地,再在那条消息里插一段 `<image_local_path>…</image_local_path>`(紧跟 `image_blob_ref`)——
 * 也不是人说的。
 */
function isPersonText(text: string): boolean {
  return !/^\s*<system-reminder\b/.test(text) && !/^\s*<image_local_path>[^<]*<\/image_local_path>\s*$/.test(text);
}

function texts(content: unknown, type: string): string[] {
  if (typeof content === 'string') return content ? [content] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part: unknown) => {
    const block = asRecord(part);
    return block?.type === type && typeof block.text === 'string' && block.text ? [block.text] : [];
  });
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * `output` 是 `{ type: 'text', text }`(也见过裸字符串);MCP 工具的 `text` 里还套着一层 JSON 化的内容块数组
 * (`[{"type":"text","text":"replied (id=msg:…)"}]`),拆成正文 —— 发送回执要从正文里认消息 id。
 */
function outputText(output: unknown): string | null {
  const text = typeof output === 'string' ? output : asRecord(output)?.type === 'text' ? asRecord(output)!.text : null;
  if (typeof text !== 'string') return null;
  try {
    const blocks = JSON.parse(text) as unknown;
    if (Array.isArray(blocks) && blocks.length > 0 && blocks.every((block: unknown) => asRecord(block)?.type === 'text')) {
      return blocks.map((block: unknown) => String(asRecord(block)!.text ?? '')).join('\n');
    }
  } catch {
    // 不是内容块数组：原样就是正文。
  }
  return text;
}

/** CodeBuddy 内置工具用 Claude Code 的名字(发行包 2.179.3 里核过)。名单外(含 `mcp__*`)一律 'other'。 */
const codebuddyToolKind = toolKindTable({ read: ['Read'], edit: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'], execute: ['Bash', 'BashOutput', 'KillShell'], search: ['Grep', 'Glob'], fetch: ['WebFetch', 'WebSearch'] });
