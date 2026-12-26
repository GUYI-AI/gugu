import { sliceWholeCharacters } from '@gugu/core/shared/unicodeSlice';
import { fencedLineMask } from '@gugu/core/shared/markdownFences';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import type { ToolNode, TranscriptItem, TranscriptTurn, TranscriptTurnOutcome } from '../acp/client';
import { messageReferenceId } from '../acp/client';
import { z } from 'zod';
import { compareTurns, transcriptTurnOutcomeSchema, withoutHelpLink } from '../acp/models/turns';
import { previewActivitySourceSchema } from './preview-activity';
import type { PreviewActivity, PreviewActivitySources } from './preview-activity';

/**
 * MessagePreview(#6357):working 栏悬浮卡的线上契约 + 宿主侧投影。纯函数、无 node 依赖。
 * 宿主把 agent 最近几个回合原样按时间顺序投影成卡片内容,推到 `gugu:preview:{chat}:{agent}`;
 * 不按替哪个 chat 做来切段或过滤(#6573)。
 */

export const MESSAGE_PREVIEW_RPC = {
  subscribe: 'taskpage.preview.subscribe',
  keepalive: 'taskpage.preview.keepalive',
  unsubscribe: 'taskpage.preview.unsubscribe',
} as const;

export const MESSAGE_PREVIEW_EVENT = 'preview';

/** 与 gugu-backend `chat.message_preview_relay` 拼的 topic 逐字相同。 */
export function messagePreviewTopic(chatId: string, agentId: string): string {
  return `gugu:preview:${chatId}:${agentId}`;
}

/** working 栏的状态键(`agentRunningVerb.ts`)+ `messaging`(咕咕发消息工具)。 */
export type MessagePreviewStateKey =
  | 'reading'
  | 'searching'
  | 'editing'
  | 'executing'
  | 'thinking'
  | 'running'
  | 'messaging';

export type MessagePreviewEntry =
  /** 一条输入,只给投递信封里的消息 id;正文由 viewer 按自己的权限取。null = 没有 id(owner 在任务里直接打的字)。 */
  | ({ kind: 'prompt'; id: string; messageId: string | null } & PreviewActivity)
  | ({ kind: 'text'; id: string; text: string; truncated: boolean; at: number | null } & PreviewActivity)
  /** 只有类别与次数,工具名/参数/输出不出设备。 */
  | { kind: 'tool'; id: string; state: MessagePreviewStateKey; count: number };

export type MessagePreviewPayload = {
  activityVersion?: 1;
  chatId: string;
  agentId: string;
  /** 同一 epoch 内单调递增;宿主重启换 epoch。 */
  rev: number;
  epoch: string;
  running: boolean;
  /** 此刻在做什么;null = 在写正文。 */
  now: MessagePreviewStateKey | null;
  /** 最后一轮怎么收的(harness 自己报的结局:做完 / 被拒 / 出错 / 被打断);null = 还在跑或还没有回合。 */
  ended: TranscriptTurnOutcome | null;
  entries: MessagePreviewEntry[];
  at: number;
  /**
   * The card's top line: tool calls in the last five minutes, and when the agent last did anything (host clock).
   * Both are absent from an older host.
   */
  toolCalls?: number;
  activeAt?: number | null;
  /** 宿主读不到这条会话(如 `record_not_found`):带上时间线服务的原错误码,其余字段是空投影。 */
  error?: { code: string; message: string };
};

/** 投影本身(载荷减去 chat/agent/rev/epoch/at)。 */
export type MessagePreviewProjection = Pick<MessagePreviewPayload, 'running' | 'now' | 'ended' | 'entries' | 'error' | 'activityVersion'>;

export const MESSAGE_PREVIEW_MAX_ENTRIES = 6;
const previewStateSchema = z.enum(['reading', 'searching', 'editing', 'executing', 'thinking', 'running', 'messaging']);
const previewActivity = { activityVersion: z.literal(1).optional(), activity: previewActivitySourceSchema.nullable().optional() };
/** Private worker projection: no transcript, tool arguments, output or thinking crosses this boundary. */
export const messagePreviewProjectionSchema = z.object({
  running: z.boolean(), now: previewStateSchema.nullable(), ended: transcriptTurnOutcomeSchema.nullable(),
  activityVersion: z.literal(1).optional(),
  entries: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('prompt'), id: z.string(), messageId: z.string().nullable(), ...previewActivity }),
    z.object({ kind: z.literal('text'), id: z.string(), text: z.string(), truncated: z.boolean(), at: z.number().nullable(), ...previewActivity }),
    z.object({ kind: z.literal('tool'), id: z.string(), state: previewStateSchema, count: z.number().int().positive() }),
  ])).max(MESSAGE_PREVIEW_MAX_ENTRIES),
});
/** 原话只留尾部 70 字(卡片一行约 23 个汉字,约 3 行)。 */
export const MESSAGE_PREVIEW_TEXT_LIMIT = 70;

function isToolNode(item: TranscriptItem): item is ToolNode {
  return item.kind.endsWith('-tool-call') || item.kind === 'tool-group';
}

const MESSAGING_TOOL = /(?:^|[._])message_(?:send|reply|send_file)\b/;

function stateOfTool(node: ToolNode): MessagePreviewStateKey {
  if (node.kind === 'tool-group') {
    const head = node.children.at(0);
    return head ? stateOfTool(head) : 'running';
  }
  if (MESSAGING_TOOL.test(node.title)) return 'messaging';
  switch (node.kind) {
    case 'read-tool-call': return 'reading';
    case 'search-tool-call':
    case 'web-fetch-tool-call': return 'searching';
    case 'patch-tool-call': return 'editing';
    case 'execute-tool-call': return 'executing';
    default: return 'running';
  }
}

/** Link and picture addresses go before the cut, so the tail of one never shows as words. Code is left as written. */
function withoutLinkTargets(text: string): string {
  const fenced = fencedLineMask(text);
  return text.split('\n').map((line, index) => fenced[index] ? line : line.replace(
    /(`+)(?!`)[^\n]*?\1(?!`)|(!\[[^\]\n]*\]|\])\((?:<[^>\n]*>|[^()\n]|\([^()\n]*\))*\)/g,
    (match, ticks: string | undefined, label: string | undefined) => ticks ? match : label === ']' ? ']()' : '![]()',
  )).join('\n');
}

/** The last words of a reply. A cut inside a code block opens it again, so the closing fence is not read as an opening one. */
function tailOfReply(text: string): string {
  const cut = Math.max(0, text.length - MESSAGE_PREVIEW_TEXT_LIMIT);
  const head = text.slice(0, cut);
  let fence = '';
  const open = fencedLineMask(`${head}\nx`, index => { fence = /`{3,}|~{3,}/.exec(head.split('\n')[index])![0]; }).at(-1);
  // A cut inside a link's label leaves its closer behind.
  const tail = sliceWholeCharacters(text, cut, text.length).replace(cut ? /^([^[\n]*?)\]\(\)/ : /(?!)/, '$1');
  return open ? `${fence}\n${tail}` : tail;
}

function pushItemEntries(
  item: TranscriptItem,
  turn: TranscriptTurn,
  lastItem: TranscriptItem | undefined,
  activity: (item: TranscriptItem) => PreviewActivity,
  push: (entry: MessagePreviewEntry) => void,
): void {
  if (item.kind === 'message' && item.role === 'user') {
    const ids = (readDeliveryEnvelope(item.text)?.segments ?? []).flatMap(({ facts }) => facts?.messageId ? [facts.messageId] : []);
    for (const messageId of ids.length ? ids : [null]) {
      push({ kind: 'prompt', id: messageId ? `${item.id}:${messageId}` : item.id, messageId, ...activity(item) });
    }
  } else if (item.kind === 'message' && item.role === 'assistant' && item.text.trim() !== '') {
    // 一回合只说了 `[NO_REPLY]` = 它不回:卡片给群里的人看,❌ 把这一声推出去。还在写的那条按前缀判,免得标记一个字一个字地闪出来。
    if (isGuguSilence(item.text, { streaming: turn.outcome === undefined && item === lastItem })) return;
    // Line breaks stay: the card needs them to tell Markdown's headings, lists and tables from the words.
    // A blank line stays too: it is what ends a table.
    const text = withoutLinkTargets(item.text).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    push({ kind: 'text', id: item.id,
      text: tailOfReply(text),
      truncated: text.length > MESSAGE_PREVIEW_TEXT_LIMIT, at: item.at ?? null, ...activity(item) });
  } else if (isToolNode(item)) {
    push({ kind: 'tool', id: item.id, state: stateOfTool(item), count: 1 });
  }
}

/** When an item shows the agent doing something. A prompt is someone else's doing. */
function agentTimes(item: TranscriptItem): (number | undefined)[] {
  if (item.kind === 'tool-group') return item.children.flatMap(agentTimes);
  if (item.kind === 'message') return item.role === 'assistant' ? [item.at] : [];
  if (item.kind === 'thinking') return [item.startedAt];
  return isToolNode(item) ? [item.at, item.completedAt, ...(item.children ?? []).flatMap(agentTimes)] : [];
}

/**
 * The card's top line, read from the same snapshot as its entries. Presence has its own copy of the recent actions, but
 * that reaches a viewer only when the agent's state changes, so through one long turn it stands still.
 */
export function previewActivityLine(snapshot: {
  turns: readonly TranscriptTurn[];
  recentActions?: readonly string[];
  lastActionAt?: number | null;
}): Required<Pick<MessagePreviewPayload, 'toolCalls' | 'activeAt'>> {
  const times = snapshot.turns.flatMap((turn) => [turn.endedAt, ...turn.items.flatMap(agentTimes)]);
  // `lastActionAt` has the subagents' calls too, which are not among the turns' items.
  const known = [snapshot.lastActionAt, ...times].filter((time): time is number => typeof time === 'number');
  return { toolCalls: snapshot.recentActions?.length ?? 0, activeAt: known.length ? Math.max(...known) : null };
}

function previewNow(running: boolean, lastItem: TranscriptItem | undefined): MessagePreviewStateKey | null {
  if (!running || !lastItem) return null;
  if (lastItem.kind === 'thinking' && lastItem.status === 'thinking') return 'thinking';
  return isToolNode(lastItem) && lastItem.status === 'running' ? stateOfTool(lastItem) : null;
}

/** 按时间顺序:每条输入一个 prompt(一批投递按信封各一个),agent 原话截尾,工具只留类别;thinking 不出。 */
export function projectMessagePreview(
  turns: readonly TranscriptTurn[],
  activitySources?: PreviewActivitySources,
): MessagePreviewProjection {
  const entries: MessagePreviewEntry[] = [];
  const push = (entry: MessagePreviewEntry) => {
    const last = entries.at(-1);
    if (entry.kind === 'tool' && last?.kind === 'tool' && last.state === entry.state) {
      last.count += entry.count;
      return;
    }
    entries.push(entry);
  };

  const ordered = [...turns].sort(compareTurns);
  let lastItem: TranscriptItem | undefined;
  for (const turn of ordered) {
    const sources = activitySources?.(turn);
    const activity = (item: TranscriptItem): PreviewActivity => sources ? {
      activityVersion: 1, activity: sources.get(messageReferenceId(turn, item.id) ?? item.id) ?? null,
    } : {};
    const items = [...turn.items].sort((a, b) => a.seq - b.seq);
    lastItem = items.at(-1);
    for (const item of items) pushItemEntries(item, turn, lastItem, activity, push);
  }

  const last = ordered.at(-1);
  const running = last !== undefined && last.outcome === undefined;
  // 最近那条 prompt 不能被窗口挤掉:卡片先要回答「它在为谁做什么」。
  const windowed = entries.slice(-MESSAGE_PREVIEW_MAX_ENTRIES);
  const lastPrompt = entries.findLast((entry) => entry.kind === 'prompt');
  if (lastPrompt && !windowed.includes(lastPrompt)) windowed[0] = lastPrompt;
  return { running, now: previewNow(running, lastItem), ended: last ? withoutHelpLink(last).outcome ?? null : null, entries: windowed,
    ...(activitySources ? { activityVersion: 1 as const } : {}) };
}
