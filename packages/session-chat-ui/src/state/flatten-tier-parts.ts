/**
 * Pure parts of `flattenTier` (state/flatten.ts): the turn pre-pass, the planning of process rows into emit ops, and
 * the summary row of a tool run (`toolRunRow`). They read only their arguments; `flattenTier` keeps the emitting state.
 */
import { toolActivationNames } from '../lib/tool-activation';
import { conversationMessages } from './conversation-messages';
import { joinContinuedTurns } from './conversation-segments';
import { withSentReplies, withSettledSentReplies } from './sent-replies';
import { agentSendOf, replyItems } from '@gugu/session-core/session-record/reply-process';
import { GUGU_CONTINUATION, type TranscriptSessionNotice } from '@gugu/session-core/acp';
import type { SegmentCtx } from '@session-chat/core/units';
import type { ChatItem, SyntheticItem, ToolRunItem, TranscriptTurn } from '@session-chat/model';
import { tallyToolRun, toolRunCategory, toolRunLabel, toolRunNow } from '@session-chat/state/tool-run';

function isRewoundMark(item: ChatItem): boolean {
  return item.kind === 'session-notice' && (item as TranscriptSessionNotice).code === 'history-reverted';
}

/** 过程行排好之后的一个单元:一行原样,或一段连续工具调用折成的一句。 */
export type EmitOp = { kind: 'row'; item: ChatItem } | { kind: 'run'; rows: ChatItem[] };

/**
 * 这一条是某个子智能体自己跑的调用吗 —— 是的话 ❌ 不进主消息列表。
 *
 * owner 2026-09-05:「子调用我不应该在主消息列表看到,应该在子智能体那里看到才对」。
 * 它归那个子智能体,读者在「输出/来源」面板它自己那张卡上看(悬浮出时间线)。
 *
 * 判据就是 `parentToolCallId` 本身:解码器给每条调用写死 null,**只有** claude 那侧的
 * `_meta.claudeCode.parentToolUseId` 会把它填上,而那个字段的语义只有一个 ——
 * 「这条调用是某个子智能体跑的」。⇒ 非空即子调用,不必再另外认爹。
 *
 * ⚠️ 必须在渲染这一层拦,不能只靠「挂到爹下面就不单独成行」:后台派出去的子智能体
 * **跨轮**才回来,拼树是按「同一轮里找爹」的,跨轮找不着就掉回顶层平铺 —— owner 截图里
 * 那一整面「获取 / 工具」的墙就是这么来的。
 *
 * ⚠️ **凡是按这条藏起来的,计数里也不能有**(见下面 `visibleProcess`)。少了这一条,
 * 折叠头会报一个「17 步」而底下只画得出 6 行,甚至报「18 步」而一行都没有 ——
 * owner 2026-09-06 原话:「没有步骤的步骤」。
 */
export function isSubagentChild(item: ChatItem | SyntheticItem): boolean {
  return 'parentToolCallId' in item && Boolean(item.parentToolCallId);
}

/** The call a sent reply (`withSentReplies`, id `<call id>:sent:<message id>`) was copied out of. */
const sentReplyCall = (id: string): string | undefined => /^(.*):sent:[^:]+$/.exec(id)?.[1];

/** Drop the sent replies whose call renders as an agent-send. */
function withoutSentRepliesOfAgentSends(turn: TranscriptTurn): TranscriptTurn {
  const sends = new Set(replyItems(turn).filter((item) => agentSendOf(item, turn)).map((item) => item.id));
  if (sends.size === 0) return turn;
  const drawnAsSend = (item: TranscriptTurn['items'][number]) => {
    const call = item.kind === 'message' ? sentReplyCall(item.id) : undefined;
    return call !== undefined && sends.has(call);
  };
  return turn.items.some(drawnAsSend) ? { ...turn, items: turn.items.filter((item) => !drawnAsSend(item)) } : turn;
}

/**
 * The turn pre-pass of `flattenTier`: sent replies joined in, continued turns merged (agent conversation), sent-reply
 * copies of agent sends dropped (session page), rewound marks taken out of their turns.
 */
function withoutContinuationPrompt(turn: TranscriptTurn): TranscriptTurn {
  const items = turn.items.filter(item => !(item.kind === 'message' && item.role === 'user' && item._meta?.[GUGU_CONTINUATION] === true));
  return items.length === turn.items.length ? turn : { ...turn, items };
}

export function prepareTierTurns(input: readonly TranscriptTurn[], ctx: SegmentCtx): {
  turns: readonly TranscriptTurn[];
  sentReplyCalls: Set<string>;
  rewoundMarks: Map<string, ChatItem>;
} {
  // Gugu's continuation of a turn stopped under an expired sign-in is not the person's words: the turn reads as one.
  let turns: readonly TranscriptTurn[] = input.map(withoutContinuationPrompt);
  const sentReplies = ctx.settled ? withSettledSentReplies : withSentReplies;
  turns = turns.map(turn => sentReplies(turn, { allDestinations: ctx.agentConversation }));
  // A turn the agent opened because one of its own tasks finished continues the turn before it (#2587).
  if (ctx.agentConversation) turns = joinContinuedTurns(conversationMessages(turns));
  // One send, drawn once. On the session page the call itself is drawn as the agent's words (agent-send, below), so the
  // reply copied out of it goes. In the agent conversation the copy is the reply bubble that carries the turn's process
  // footer and the quote anchor, so there the call stays an ordinary tool call (`sentReplyCalls`).
  const sentReplyCalls = new Set<string>();
  if (ctx.agentConversation) for (const turn of turns) for (const item of turn.items) {
    const call = item.kind === 'message' ? sentReplyCall(item.id) : undefined;
    if (call !== undefined) sentReplyCalls.add(call);
  }
  else turns = turns.map(withoutSentRepliesOfAgentSends);
  // The rewound mark is drawn once, after everything its turn drew; no other pass sees it as a turn item.
  const rewoundMarks = new Map<string, ChatItem>();
  turns = turns.map((turn) => {
    const mark = (turn.items as readonly ChatItem[]).find(isRewoundMark);
    if (!mark) return turn;
    rewoundMarks.set(turn.id, mark);
    return { ...turn, items: turn.items.filter(item => item !== mark) };
  });
  return { turns, sentReplyCalls, rewoundMarks };
}

/**
 * 把一串过程行排成要发出的单元：**连续的工具调用**折成一句（#4981，owner 2026-09-06：
 * 「连续的 tool call 可以被折叠……除了 ai 文本以外都语义化折叠」）。分类与切段规则在
 * `state/tool-run.ts`。对话布局单条也折，经典布局两条起折。子调用不进列表（见 isSubagentChild），
 * 也不算进这一句。
 *
 * 先排后发，是因为「排完剩几行」本身就是一个判据：只剩一行时外面不再套时间头
 * （owner：「过程一步可不需要折叠」「这就已经算折叠了」）。
 */
export function planEmitOps(rows: readonly ChatItem[], agentConversation: boolean | undefined): EmitOp[] {
  const ops: EmitOp[] = [];
  let run: ChatItem[] = [];
  const flush = (): void => {
    // Conversation steps stay semantic in every segment, including a lone call after a hook.
    if (run.length === 1 && !agentConversation) ops.push({ kind: 'row', item: run[0] });
    else if (run.length > 0) ops.push({ kind: 'run', rows: run });
    run = [];
  };
  for (const row of rows) {
    if (isSubagentChild(row)) continue;
    if (toolRunCategory(row, agentConversation)) {
      run.push(row);
      continue;
    }
    flush();
    ops.push({ kind: 'row', item: row });
  }
  flush();
  return ops;
}

/** The summary row of one run of consecutive tool calls (`planEmitOps`), drawn above the run's rows. */
export function toolRunRow(rows: readonly ChatItem[], runId: string, turnId: string, ctx: SegmentCtx): ToolRunItem {
  const live =
    ctx.active &&
    // 正在跑的工具是 `running`,正在想的思考是 `thinking`(#7316 起思考也进这一句)。
    rows.some((row) => {
      const status = 'status' in row ? (row as { status?: string }).status : undefined;
      return status === 'running' || (row.kind === 'thinking' && status === 'thinking');
    });
  // 跑着时这一句只说做了多少;此刻在跑哪条命令 / 在想,接在后面(`toolRunNow`),跑完自然恢复原样。
  // 对话布局不接:owner 0 号图跑着的步骤组只说「跑了 5 条命令」,❌「正在跑 cd … && export PATH=…」原始命令(10-28)。
  const now = live && !ctx.agentConversation ? toolRunNow(rows) : null;
  const toolNames = rows.flatMap(row => 'toolCallId' in row || row.kind === 'tool-group' ? toolActivationNames(row) : row.kind === 'tool' ? [...(row.toolNames ?? [])] : []);
  return {
    kind: 'tool-run',
    id: runId,
    turnId,
    label: toolRunLabel(tallyToolRun(rows, ctx.agentConversation), ctx.translate),
    stepCount: rows.length,
    ...(toolNames.length ? { toolNames } : {}),
    ...(live ? { live: true as const } : {}),
    ...(now ? { now } : {}),
  };
}
