import { isSubagentChild } from './subagent-child';
export { isSubagentChild } from './subagent-child';
/**
 * Pure parts of `flattenTier` (state/flatten.ts): the turn pre-pass, the planning of process rows into emit ops, and
 * the summary row of a tool run (`toolRunRow`). They read only their arguments; `flattenTier` keeps the emitting state.
 */
import { toolActivationNames } from '../lib/tool-activation';
import { conversationMessages, type ConversationProjectionCache } from './conversation-messages';
import { joinContinuedTurns, type ContinuedTurnCache } from './conversation-segments';
import { withSentReplies, withSettledSentReplies } from './sent-replies';
import { agentSendOf, turnInputs } from '@gugu/session-core/session-record/reply-process';
import type { TranscriptSessionNotice } from '@gugu/session-core/acp';
import { presentedField, type SegmentCtx } from '@session-chat/core/units';
import type { ChatItem, ToolRunItem, TranscriptTurn } from '@session-chat/model';
import { tallyToolRun, toolRunCategory, toolRunLabel, toolRunNow } from '@session-chat/state/tool-run';

function isRewoundMark(item: ChatItem): boolean {
  return item.kind === 'session-notice' && (item as TranscriptSessionNotice).code === 'history-reverted';
}

/** 过程行排好之后的一个单元:一行原样,或一段连续工具调用折成的一句。 */
export type EmitOp = { kind: 'row'; item: ChatItem } | { kind: 'run'; rows: ChatItem[] };

/** The call a sent reply (`withSentReplies`, id `<call id>:sent:<message id>`) was copied out of. */
const sentReplyCall = (id: string): string | undefined => /^(.*):sent:[^:]+$/.exec(id)?.[1];

/** Drop the sent replies whose call renders as an agent-send. */
function withoutSentRepliesOfAgentSends(turn: TranscriptTurn): TranscriptTurn {
  const inputs = turnInputs(turn);
  const sends = new Set(inputs.items.filter((item) => agentSendOf(item, inputs)).map((item) => item.id));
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
type PreparedTurn = { turn: TranscriptTurn; rewound?: ChatItem };
export type TierPlanCache = {
  projections: ConversationProjectionCache;
  joins: ContinuedTurnCache;
  prepared: WeakMap<TranscriptTurn, PreparedTurn>;
};

export function prepareTierTurns(input: readonly TranscriptTurn[], ctx: Pick<SegmentCtx, 'agentConversation' | 'settled'>, cache?: TierPlanCache): {
  turns: readonly TranscriptTurn[];
  rewoundMarks: Map<string, ChatItem>;
} {
  let turns: readonly TranscriptTurn[] = input;
  const sentReplies = ctx.settled ? withSettledSentReplies : withSentReplies;
  turns = turns.map(turn => sentReplies(turn, { allDestinations: ctx.agentConversation }));
  // A turn the agent opened because one of its own tasks finished continues the turn before it (#2587).
  if (ctx.agentConversation) turns = joinContinuedTurns(conversationMessages(turns, cache?.projections), cache?.joins);
  const rewoundMarks = new Map<string, ChatItem>();
  turns = turns.map(turn => {
    let ready = cache?.prepared.get(turn);
    if (!ready) {
      // On the session page the send call itself is drawn as the agent's words, not a second reply bubble.
      const projected = ctx.agentConversation ? turn : withoutSentRepliesOfAgentSends(turn);
      const rewound = (projected.items as readonly ChatItem[]).find(isRewoundMark);
      ready = { turn: rewound ? { ...projected, items: projected.items.filter(item => item !== rewound) } : projected, rewound };
      cache?.prepared.set(turn, ready);
    }
    // A rewind notice draws once at the end, outside the turn's process.
    if (ready.rewound) rewoundMarks.set(ready.turn.id, ready.rewound);
    return ready.turn;
  });
  return { turns, rewoundMarks };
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
  return presentedField<ToolRunItem, 'label', Parameters<typeof toolRunLabel>>({
    kind: 'tool-run',
    id: runId,
    turnId,
    label: '',
    stepCount: rows.length,
    ...(toolNames.length ? { toolNames } : {}),
    ...(live ? { live: true as const } : {}),
    ...(now ? { now } : {}),
  }, 'label', toolRunLabel, [tallyToolRun(rows, ctx.agentConversation), (ctx.rowPresentation ?? ctx).translate, ctx.agentConversation]);
}
