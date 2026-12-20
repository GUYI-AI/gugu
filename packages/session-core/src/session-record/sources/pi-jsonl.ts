import { isAbsolute, join } from 'node:path';
import { teamCreditReason } from '../team-credits';

import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordContentBlock as ContentBlock } from './shared';

import type { RecordBoundary, RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import { findUnder, isFile } from './find-file';
import {
  SessionRecordNotFoundError,
  asRecord,
  boundaryEntry,
  messageEvent,
  parseTimestamp,
  type SessionRecordSourceOptions,
  toolCallResult,
  toolCallStart,
  toolKindTable,
  failedBoundary,
} from './shared';
import { createTreeJsonlSource, type TreeNode } from './tree-jsonl';

/** pi 的会话文件(pi `docs/session-format.md`):条目经 `id` / `parentId` 成树，文件头(`type: session`)不在树上。 */
export function createPiJsonlSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions): SessionRecordSource {
  return createTreeJsonlSource(locator, options, () => resolveSessionFile(locator), {
    name: 'pi',
    toNode: (raw) =>
      raw.type === 'session' || typeof raw.id !== 'string'
        ? null
        : { id: raw.id, parentId: typeof raw.parentId === 'string' ? raw.parentId : null, raw },
    // A person's message opens a turn; `/tree` navigation writes a branch summary at the point it moved to.
    kind: (node) => node.raw.type === 'branch_summary' ? 'rewind'
      : node.raw.type === 'message' && asRecord(node.raw.message)?.role === 'user' ? 'prompt' : 'line',
    decode
  });
}

/**
 * 终端腿上咕咕记下的是会话文件的绝对路径(pi 扩展报 `ctx.sessionManager.getSessionFile()`);
 * ACP 腿记下的是 pi 自己的会话 id(pi-acp 用 pi 的 `sessionId` 当 ACP 会话 id),
 * 文件名是 `<时间戳>_<会话 id>.jsonl`,在 `sessions/<工作目录改写>/` 下。
 */
async function resolveSessionFile(locator: SessionRecordLocator): Promise<string> {
  const id = locator.providerSessionId;
  if (isAbsolute(id)) {
    if (await isFile(id)) return id;
    throw new SessionRecordNotFoundError(`pi 会话文件不在了：${id}`, [id]);
  }
  const suffix = `_${id}.jsonl`;
  const hit = await findUnder(locator.roots, '', (name) => name.endsWith(suffix));
  if (hit) return hit;
  throw new SessionRecordNotFoundError(
    `找不到 pi 会话记录：sessionId=${id}`,
    locator.roots.map((root) => join(root, '*', `*${suffix}`))
  );
}

// 消息形状见 pi `docs/message-types.md`:user / assistant / toolResult 三种进时间线;
// system、自定义这些是给模型看的上下文，不是谁说的话;压缩条目读成那次压缩。

/**
 * The id a pi record's user message goes by: pi's own entry id, which pi-acp answers the prompt with (`userMessageId`).
 * Whoever maps a pi entry to that message (the phone's input identity) takes it from here.
 */
export const piUserMessageId = (entryId: string): string => entryId;

function decode(entry: TreeNode): RecordEntry[] {
  if (entry.raw.type === 'compaction') return decodeCompaction(entry);
  if (entry.raw.type !== 'message') return [];
  const message = asRecord(entry.raw.message);
  if (!message) return [];
  const at = typeof message.timestamp === 'number' ? message.timestamp : parseTimestamp(entry.raw.timestamp);
  const stamp = at !== undefined ? { at } : {};
  const key = (index: number) => `pi:${entry.id}#${index}`;
  if (message.role === 'user') {
    return blocksOf(message.content).map((block, index) => ({
      key: key(index), ...stamp, event: messageEvent('user', block, piUserMessageId(entry.id)),
    }));
  }

  if (message.role === 'toolResult') {
    const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : entry.id;
    const blocks = blocksOf(message.content);
    return [{
      key: key(0),
      ...stamp,
      event: toolCallResult(toolCallId, message.isError === true ? 'failed' : 'completed', {
        text: blocks.filter((block) => block.type === 'text').map((block) => block.text).join('\n'),
        images: blocks.filter((block) => block.type === 'image'),
      })
    }];
  }

  if (message.role !== 'assistant') return [];
  const out: RecordEntry[] = [];
  const blocks = Array.isArray(message.content) ? message.content : [];
  blocks.forEach((value: unknown, index) => {
    const event = assistantBlock(asRecord(value), key(index));
    if (event) out.push({ key: key(index), ...stamp, event });
  });
  const boundary = boundaryOf(message.stopReason, blocks.some((block: unknown) => asRecord(block)?.type === 'toolCall'));
  // pi-ai stamps `message.timestamp` before the request goes out; the record line is written once the reply is whole,
  // so the turn ends at the line's time, not at the start of its last model call.
  if (boundary) out.push(boundaryEntry(`pi:${entry.id}`, parseTimestamp(entry.raw.timestamp), assistantBoundary(boundary, message)));
  return out;
}

function decodeCompaction(entry: TreeNode): RecordEntry[] {
  // pi `docs/compaction.md` `CompactionEntry`: the compaction, done, where it happened, with its summary.
  const at = parseTimestamp(entry.raw.timestamp);
  const tokens = entry.raw.tokensBefore;
  return [{ key: `pi:${entry.id}#0`, ...(at !== undefined ? { at } : {}), event: { kind: 'compaction', compactionId: entry.id, status: 'completed',
    ...(typeof entry.raw.summary === 'string' && entry.raw.summary ? { summary: entry.raw.summary } : {}),
    ...(typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? { preTokens: tokens } : {}) } }];
}

function assistantBoundary(boundary: RecordBoundary, message: Record<string, unknown>): RecordBoundary {
  // A Gugu credit refusal is said by its typed card; any other failure keeps what Pi recorded the provider saying.
  const failed = boundary.kind === 'turn_failed' ? failedBoundary(message.errorMessage) : null;
  if (failed) {
    const team = teamCreditReason(message.errorMessage);
    if (team) { failed.creditExhausted = true; failed.teamCreditReason = team; }
    else if (guguCreditExhausted(message.errorMessage)) failed.creditExhausted = true;
  }
  return failed ?? boundary;
}

function guguCreditExhausted(error: unknown): boolean {
  if (typeof error !== 'string') return false;
  try {
    const payload = asRecord(JSON.parse(error.slice(error.indexOf('{'))));
    const refusal = asRecord(payload?.error) ?? payload;
    return refusal?.code === 'credits_exhausted'
      && typeof refusal.message === 'string' && /咕咕积分|Gugu credits/i.test(refusal.message);
  } catch { return false; }
}

function assistantBlock(block: Record<string, unknown> | null, messageId: string): NormalizedEvent | null {
  if (block?.type === 'text' && typeof block.text === 'string' && block.text) {
    return { kind: 'message', role: 'assistant', messageId, text: block.text };
  }
  if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
    return { kind: 'thinking', messageId, text: block.thinking };
  }
  if (block?.type === 'toolCall' && typeof block.id === 'string') {
    const name = typeof block.name === 'string' ? block.name : 'tool';
    return toolCallStart(block.id, name, piToolKind(name), block.arguments);
  }
  return null;
}

/**
 * pi 的 `stopReason`(pi-ai `StopReason`):`toolUse` 是还要接着干,❌ 不是边界。
 * 带工具调用的 `length` 也不是:pi 的循环(`agent-loop.ts`)把这些被截断的调用全判失败
 * (`failToolCallsFromTruncatedMessage`),再接着跑下一步;只有不带调用的 `length` 才结束这一轮。
 */
function boundaryOf(stopReason: unknown, hasToolCalls: boolean): RecordBoundary | null {
  switch (stopReason) {
    case 'stop':
      return { kind: 'turn_end', stopReason: 'end_turn' };
    case 'error':
      return { kind: 'turn_failed' };
    case 'length':
      return hasToolCalls ? null : { kind: 'turn_end', stopReason: 'max_tokens' };
    case 'aborted':
      return { kind: 'turn_aborted' };
    default:
      return null;
  }
}

/** user / toolResult 的 content:一个字符串，或 text / image 块。 */
function blocksOf(content: unknown): ContentBlock[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: ContentBlock[] = [];
  for (const value of content) {
    const block = asRecord(value);
    if (block?.type === 'text' && typeof block.text === 'string') out.push({ type: 'text', text: block.text });
    else if (block?.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      out.push({ type: 'image', data: block.data, mimeType: block.mimeType });
    }
  }
  return out;
}

/** pi 内置工具名 → ACP ToolKind。名单外一律 'other'。 */
const piToolKind = toolKindTable({ read: ['read'], edit: ['edit', 'write'], execute: ['bash'], search: ['grep', 'find', 'ls'] });
