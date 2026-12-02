import { decorateConversationDensity } from './conversation-density';
import { conversationOutput } from './conversation-process';
import { sentMessagesOf } from './sent-replies';
import { activityArtifacts } from './activity-artifacts';
import { planConversationSegments } from './conversation-segments';
import { isSubagentChild, planEmitOps, prepareTierTurns, toolRunRow, type EmitOp } from './flatten-tier-parts';
import { continuedActivityHeader, foldActivityUnits, hasUnconfirmedSend, incomingActivity, outgoingActivity, pendingActivity,
  type AgentActivityEvent, type AgentActivityGroup } from './agent-activity';
/**
 * flatten — segment a transcript into a two-tier UnitsView.
 *
 * flattenTier() is the pure per-tier segmenter. ChatRoot calls it via two
 * tier-scoped createMemos:
 *
 *   committedUnits  — stable; recomputes only when committed() identity
 *                     changes (turn_done / prepend / seed). The framework memo
 *                     replaces the old WeakMap segmentCache.
 *   activeUnits     — re-segments the running turn on every streaming tick;
 *                     units whose content did not change keep last tick's
 *                     objects (keepUnchangedUnits), so keyed rows and their
 *                     measures only re-run for what changed. A long live turn
 *                     no longer rebuilds every step per update.
 *
 * The two tiers are joined into an UnitsView (virtual concat) that never
 * allocates a full array per tick. All downstream consumers use
 * UnitsView.at(i) / .length instead of direct array access.
 *
 * ── Seam gap ─────────────────────────────────────────────────────────────────
 *
 * The cross-tier boundary seam (last committed unit → first active unit) is
 * resolved by passing the last committed unit's kind as `prevKind` to
 * flattenTier when building activeUnits.
 *
 * ── Day boundary ─────────────────────────────────────────────────────────────
 *
 * A `day-separator` unit is emitted before the first turn of each new local
 * calendar day. It is a unit of its own (not a decoration on the message under
 * it) so that measurement and `scrollToItem` addressing both stay unchanged —
 * see the rationale on `day-separator.def.tsx`.
 *
 * The day context crosses tiers the same way `prevKind` does: `prevDayKey` in,
 * `trailingDayKey()` out. Without it the committed→active seam would re-announce
 * a day that is already on screen every time the user sends a message.
 *
 * ── Identity ─────────────────────────────────────────────────────────────────
 *
 * Segmenters must mint stable unit ids (${itemId}#${key}) so that the SolidJS
 * <For> over visible units never unnecessarily remounts rows, which would lose
 * the nodeMemo / blockMemo measure caches.
 *
 * ── Helpers ───────────────────────────────────────────────────────────────────
 *
 * flattenTier(items, ctx, segmenters, unitDefs?, prevKind?, prevDayKey?)
 *                               — pure; returns a RenderUnit[] for one tier.
 * trailingDayKey(turns, fallback?)
 *                               — the day context a tier hands to the next one.
 * UnitsView                     — virtual two-tier concat: .length / .at(i).
 * makeUnitsView(c, a)           — combine committedUnits + activeUnits.
 */

import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { agentSendOf } from '@gugu/session-core/session-record/reply-process';
import { CONVERSATION_BLOCK_GAP, CONVERSATION_UTTERANCE_GAP, resolveSeamGap } from '@session-chat/core/spacing';
import type { FoldGate, ItemSegmenter, Margin, RenderUnit, SegmentCtx } from '@session-chat/core/units';
import { hasConversationActions } from '@session-chat/components/rows/message/conversation-body';
import { stampGroupRoles } from '@session-chat/core/units';
import { localDayKey } from '@session-chat/lib/day-boundary';
import type { ChatItem, ChatMessage, FileChangeSummaryItem, SyntheticItem, TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { fileChangeSummary, isListedInSummary, successfulFileDiff } from '@session-chat/state/file-change-summary';
import { collectOpenedOutputs, openedFilePath, openedOutputKey, outputsOfRun, type OpenedEntry } from '@session-chat/state/opened-outputs';
import { completedTurnResult, itemIsUser, pendingTurnHeader, placeholderTurnHeader, planTurnFoldRuns, turnFoldView, turnProcessExpanded, type TurnFoldPlan, type TurnFoldRun } from '@session-chat/state/turn-fold';
import { isEmptyAgentTurn } from './turn-visibility';
import { processHookNotice } from '@session-chat/lib/hook-notice';

export { lastConversationMessage } from './conversation-density';
export { planTurnFold, turnProcessId } from '@session-chat/state/turn-fold';
export type { TurnFoldPlan, TurnFoldSegment } from '@session-chat/state/turn-fold';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * 这条是别的 agent 投递进来的，不是这里的人打的字（#4981）。
 *
 * owner 2026-09-06:「别的 agent 给这个 agent 发的信息其实也是通知，也不应该计入消息，
 * 更不应该有 stick 效果」。⇒ 它照旧显示（投递卡），但**不占「人刚发言」那个身份**：
 * 不触发底部预留把视图拽过去、「取回指令」也不会把别人的话塞进你的输入框。
 * 判据是 core 的 `isDeliveryEnvelope`：以信封开头的都算，读方一时读不出的那条也不冒充人说的话。
 */
export function isDeliveredFromAgent(item: ChatItem): boolean {
  if (item.kind !== 'message' || (item as ChatMessage).role !== 'user') return false;
  const message = item as ChatMessage;
  // The message presenter replaces the envelope with its body; the authenticated source remains here.
  return !!message.guguDelivery || message._meta?.guguOwnerInput === false || isDeliveryEnvelope(message.text);
}

/**
 * 这一轮的原始用户指令，给 turn-outcome 行的「取回指令」用。
 *
 * 只认 `initiator === 'user'` 的 turn：agent 自己发起的后台 turn 里也可能出现 role=user 的
 * 条目（工具回灌的合成消息），把那种东西塞回输入框会让用户看到一条自己没写过的指令。
 * 取**第一条**而不是最后一条：一个 turn 的开场白才是它在跑的那条指令。
 */
function turnPrompt(turn: TranscriptTurn): { text: string; itemId: string } | undefined {
  if (turn.initiator !== 'user') return undefined;
  for (const item of turn.items as readonly ChatItem[]) {
    if (!itemIsUser(item)) continue;
    // 别的 agent 投递进来的那条不是「你写的指令」—— 塞回输入框等于让你重发别人的话。
    if (isDeliveredFromAgent(item)) continue;
    const text = (item as ChatMessage).text.trim();
    if (text) return { text, itemId: item.id };
  }
  return undefined;
}

// ── ItemNode ──────────────────────────────────────────────────────────────────

/** A node in a nested tool-call render tree. */
export type ItemNode = {
  item: ChatItem;
  children: ItemNode[];
};

// ── flattenTier ───────────────────────────────────────────────────────────────

// The live line defaults open and reads its toggle in reverse.
function processToggleId(id: string, live: boolean): string {
  return live ? `${id}:live` : id;
}

type SentReplyCalls = ReturnType<typeof prepareTierTurns>['sentReplyCalls'];

class TierEmitter {
  readonly out: RenderUnit[] = [];
  lastKind: string | undefined;
  private lastDayKey: string | undefined;
  conversationOwner: string | undefined;
  activityEvent: AgentActivityEvent | undefined;
  private lastUtterance: RenderUnit['conversationUtterance'];
  private sendTurn: TranscriptTurn | undefined;
  private readonly marginOf: (kind: string) => Margin | undefined;

  constructor(
    readonly ctx: SegmentCtx,
    private readonly segmenters: Record<string, ItemSegmenter>,
    private readonly sentReplyCalls: SentReplyCalls,
    unitDefs: Record<string, { margin?: Margin }> | undefined,
    prevKind: string | undefined,
    prevDayKey: string | undefined,
    previousRow: RenderUnit | undefined,
  ) {
    this.marginOf = (kind) => unitDefs?.[kind]?.margin;
    this.lastKind = prevKind;
    this.lastDayKey = prevDayKey;
    this.lastUtterance = previousRow?.conversationUtterance;
  }

  // The send destination is relative to the delivery this turn was answering.
  beginTurn(turn: TranscriptTurn): void {
    this.sendTurn = turn;
    // A turn without a start time supplies no evidence about the calendar.
    if (turn.startedAt === undefined) return;
    const dayKey = localDayKey(turn.startedAt);
    if (dayKey !== this.lastDayKey) {
      this.lastDayKey = dayKey;
      this.processItem({ kind: 'day-separator', id: `${turn.id}:day`, startedAt: turn.startedAt });
    }
  }

  planRows(rows: readonly ChatItem[]): EmitOp[] {
    return planEmitOps(rows, this.ctx.agentConversation);
  }

  processItem(item: ChatItem | SyntheticItem, folds?: readonly FoldGate[], owner = this.conversationOwner): void {
    if (isSubagentChild(item)) return;
    const { ctx, segmenters } = this;
    const hook = ctx.agentConversation ? processHookNotice(item as ChatItem) : null;
    if (hook) item = { kind: 'message', id: item.id, seq: 'seq' in item ? item.seq : undefined, role: 'assistant', text: hook.body, hookNotice: hook };
    const seg = segmenters[item.kind];
    if (!seg) return;
    const group = seg.segment(item, ctx);
    const chrome = seg.chrome;

    stampGroupRoles(group);
    if (group.length === 0) return;
    if (owner) for (const u of group) u.conversationProcessOwner = owner;
    const activity = this.activityEvent ?? (ctx.agentConversation && item.kind === 'message'
      ? incomingActivity(item as ChatMessage, ctx) : null);
    if (activity) for (const u of group) u.activityEvent = activity;
    if (ctx.revealAllFolds && folds) for (const u of group) u.folds = folds;

    // Copy chrome from the segmenter onto each unit (allows UnitRow to read it
    // without looking up the segmenter). The chrome value is stable (segmenter
    // is module-level, not data-dependent).
    if (chrome) {
      for (const u of group) {
        u.chrome ??= chrome;
      }
    }

    this.stampSpacing(item, group, owner);
    this.lastKind = group[group.length - 1].kind;
    this.out.push(...group);
  }

  private stampSpacing(item: ChatItem | SyntheticItem, group: RenderUnit[], owner: string | undefined): void {
    // Resolve the inter-group gap and assign it to the first unit of each
    // group (except the very first group overall, which gets gapBefore = 0).
    if (this.lastKind !== undefined) {
      group[0].gapBefore = resolveSeamGap(this.lastKind, group[0].kind, this.marginOf);
    }
    if (this.ctx.agentConversation) {
      const startsUtterance = item.kind === 'turn-process' || (item.kind === 'message' && item.role === 'user');
      const utterance = owner ?? (startsUtterance ? item.id : undefined);
      if (utterance && this.lastUtterance) {
        group[0].gapBefore = this.lastUtterance === utterance ? CONVERSATION_BLOCK_GAP : CONVERSATION_UTTERANCE_GAP;
      }
      if (utterance) for (const u of group) u.conversationUtterance = utterance;
      this.lastUtterance = utterance;
    }
  }

  /**
   * 对话布局里一轮的回复(owner 0 号图):名字 + 过程行一行,过程展开的步骤在它下面,气泡在最下面 ——
   * ❌ 气泡先画、步骤挂在气泡底下。这一轮每条输出(message_send 发出去的也是)各自一个气泡,同一个名字下面排着。
   */
  emitConversationReply(reply: ChatMessage, sent: readonly ChatMessage[], steps: () => void, bodyActivity = this.activityEvent,
    folded?: { output: ChatMessage; activity: AgentActivityEvent | undefined }): RenderUnit | undefined {
    const { out } = this;
    const processActivity = this.activityEvent;
    const head = `${reply.conversationProcess?.id ?? reply.id}:head`;
    // 头不带正文:话只在气泡里画一次(找、复制、计数都只见一份)。
    this.processItem({ ...reply, id: head, text: '', attachments: undefined, conversationPart: 'head' });
    steps();
    // 时间、复制那一行只给收了口那一轮的最后一句(设计稿 0 号「轮次结束且有正文才出 tail」);中途的气泡不带(owner 10-28)。
    const tail = !reply.conversationProcess?.live;
    this.activityEvent = bodyActivity;
    let tailRow: RenderUnit | undefined;
    for (const output of [...sent, reply]) {
      const start = out.length;
      this.processItem({ ...output, conversationProcess: undefined, conversationPart: 'body', conversationHead: head, ...(tail && output === reply ? { conversationTail: true } : {}) });
      if (tail && output === reply && out.length > start) tailRow = out.at(-1);
    }
    if (folded) {
      this.activityEvent = folded.activity;
      this.processItem({ ...folded.output, conversationProcess: undefined, conversationPart: 'body', conversationHead: head });
    }
    this.activityEvent = processActivity;
    return tailRow;
  }

  /** 发出排好的单元。一句折叠展开(同一把 ViewState 开关)时在摘要行下面还原成原始行。 */
  emitOps(ops: readonly EmitOp[], turnId: string, folds: readonly FoldGate[] = []): void {
    const { ctx, sentReplyCalls, sendTurn } = this;
    for (const op of ops) {
      if (op.kind === 'row') {
        // agent 经 message_send / session_message 说的话:画成它说的话、标明发到了哪里,❌ 一行「调用了 MCP 工具」。
        const send = !ctx.agentConversation && 'toolCallId' in op.item && !sentReplyCalls.has(op.item.id) ? agentSendOf(op.item as TranscriptItem, sendTurn) : null;
        this.processItem(send
          ? { kind: 'agent-send', id: op.item.id, turnId, send, status: (op.item as { status?: string }).status === 'running' ? 'running' : 'done', ...sentMessagesOf(op.item as TranscriptItem) }
          : op.item, folds);
        continue;
      }
      const runId = toolRunId(turnId, op.rows[0].id);
      const expanded = ctx.revealAllFolds || (ctx.isTurnProcessExpanded?.(runId) ?? false);
      this.processItem(toolRunRow(op.rows, runId, turnId, ctx), folds);
      if (expanded) {
        for (const row of op.rows) this.processItem(row, [...folds, { id: runId, stored: true }]);
      }
    }
  }
}

function planTierTurns(turns: readonly TranscriptTurn[], ctx: SegmentCtx, prevDayKey: string | undefined) {
  // 每轮的条目拷一份 —— 下面的折叠合并要在上面挪东西。
  // (这里曾有一段「把被回合边界劈成两半的同一句话缝回去」:那是给 250 ms 静默收轮的
  //  症状打的补丁。轮的边界改成真信号后(session-runtime cell.ts `isAgentCycleEnd`),
  //  句子不再被劈,补丁随之拆除 —— ❌ 守卫的对象没了、守卫还在。)
  // agent 打开给人看的文件 / 网页(#7193):那一步只在折起来的过程里作为一行出现(工作记录),
  // 别处(不折的一轮、回复之后的尾巴、手机上只画卡的那一块)由最后那张卡代表它,❌ 同一件事画两遍。
  // 还在跑的那一轮不挂卡(#7305,判据见 collectOpenedOutputs),那一步也就不藏,照普通工具调用显示。
  const opened = collectOpenedOutputs(turns, { live: ctx.active });
  const openSteps = new Set<ChatItem>(opened.flat().map((entry) => entry.item));
  const outsideProcess = (rows: readonly ChatItem[]) => rows.filter((item) => !openSteps.has(item) && (ctx.active || !successfulFileDiff(item)));
  const latestTurnId = ctx.latestTurnId ?? turns.at(-1)?.id;
  const hidden = turns.map(turn => !ctx.active && turn.id !== latestTurnId && isEmptyAgentTurn(turn));
  const turnItems: ChatItem[][] = turns.map((turn, index) => hidden[index]
    ? (turn.items as readonly ChatItem[]).filter(itemIsUser) : [...(turn.items as readonly ChatItem[])]);

  // 连续折叠回合合并成一条(#4981),判据在 `planTurnFoldRuns`。
  const { folds: foldPlans, runs: foldRuns, absorbed } = planTurnFoldRuns(
    turns.map((turn, i) => ({ ...turn, items: turnItems[i] }) as TranscriptTurn),
    prevDayKey,
    ctx.foldTurnProcess === true && !ctx.agentConversation,
    ctx.active,
    ctx.agentConversation === true
  );
  return { opened, outsideProcess, latestTurnId, hidden, turnItems, foldPlans, foldRuns, absorbed };
}

type TierTurnPlan = ReturnType<typeof planTierTurns>;
type OutsideProcess = TierTurnPlan['outsideProcess'];

type TurnEmission = {
  turn: TranscriptTurn;
  completionResult: ReturnType<typeof completedTurnResult>;
  inlineCompletion: boolean;
  resultOwner: string | undefined;
  replyRow: RenderUnit | undefined;
  hasArtifacts: boolean;
  artifactItems: Set<string>;
  turnOutputs: OpenedEntry[];
};

function isLatestEmptyAgentTurn(turn: TranscriptTurn, latestTurnId: string | undefined, active: boolean): boolean {
  return !active && turn.id === latestTurnId && isEmptyAgentTurn(turn);
}

function emitTurnLead(emit: TierEmitter, turn: TranscriptTurn, items: readonly ChatItem[], hidden: boolean, latestTurnId: string | undefined): boolean {
  const { ctx } = emit;
  if (hidden) {
    for (const item of items) emit.processItem(item);
    return true;
  }
  if (isLatestEmptyAgentTurn(turn, latestTurnId, ctx.active) && items.every(itemIsUser)) {
    for (const item of items) emit.processItem(item);
    emit.activityEvent = items.at(-1)?.kind === 'message' ? incomingActivity(items.at(-1) as ChatMessage, ctx) ?? undefined : undefined;
    if (!emit.activityEvent) emit.processItem({ kind: 'turn-process', id: `${turn.id}:process`, turnId: turn.id,
      startedAt: turn.startedAt, endedAt: turn.endedAt, empty: true });
    emit.activityEvent = undefined;
    return true;
  }

  /**
   * 「丢弃」过的那一轮：只留用户那条指令，agent 写到一半的输出与收尾行都不再发出。
   * 上游 stopped-run 的 Discard 删掉的正是那条被取消的助手消息 —— 用户自己说过的话不该被它带走。
   * 判定条件里带上 `cancelled`：这个开关只由被停止那一行给得出来，读到别的收尾态说明 id 撞了，
   * 那种情况下宁可什么都不做，也不要静默吞掉一轮出错的记录。
   *
   * ⚠️ 这一支必须排在取 `foldPlans` 之前，但两边其实撞不上：`planTurnFold` 对
   * 非 `done` 的收尾态一律返回 null，所以被丢弃的那一轮既折不起来、也不会被前一个锚吸收。
   */
  if (!ctx.active && turn.outcome?.kind === 'cancelled' && ctx.isTurnDiscarded?.(turn.id)) {
    let leadEnd = 0;
    while (leadEnd < items.length && itemIsUser(items[leadEnd])) leadEnd++;
    for (let i = 0; i < leadEnd; i++) emit.processItem(items[i]);
    return true;
  }

  return false;
}

function closeConversationReply(emit: TierEmitter, state: TurnEmission): void {
  const { replyRow, turn, resultOwner } = state;
  const reply = replyRow?.data as ChatMessage | undefined;
  if (state.hasArtifacts && replyRow && reply && hasConversationActions(reply)) {
    replyRow.data = { ...reply, conversationActionsMoved: true };
    emit.activityEvent = replyRow.activityEvent;
    emit.processItem({ kind: 'turn-completion', id: `${reply.id}:actions`, turnId: turn.id, text: reply.text, reply },
      undefined, resultOwner);
    emit.activityEvent = undefined;
  }
  state.replyRow = undefined;
  state.hasArtifacts = false;
}

type ConversationSegment = Extract<ReturnType<typeof planConversationSegments>[number], { kind: 'segment' }>;
type ConversationOutput = ReturnType<typeof conversationOutput>;

function initialSegmentActivity(
  ctx: SegmentCtx, turn: TranscriptTurn, block: ConversationSegment, output: ConversationOutput, inputActivity: AgentActivityEvent | undefined,
): AgentActivityEvent | undefined {
  return output.reply
    ? outgoingActivity(output.reply.id.replace(/:sent:[^:]+$/, ''), output.reply.sentAddresses, ctx,
      output.reply.sentAttachments?.length ? new Set(output.reply.sentAttachments.map(file => file.messageId)).size : 1,
      /:sent:([^:]+)$/.exec(output.reply.id)?.[1]) ?? undefined
    : pendingActivity(block.items as TranscriptItem[], turn, ctx) ?? inputActivity;
}

function activityMustStayVisible(block: ConversationSegment, turn: TranscriptTurn, ctx: SegmentCtx): boolean {
  return hasUnconfirmedSend(block.items as TranscriptItem[], turn) || block.items.some(item => 'status' in item && item.status === 'error'
    || 'toolCallId' in item && ctx.pendingToolCallIds().has(item.toolCallId));
}

function projectConversationSegment(
  emit: TierEmitter,
  turn: TranscriptTurn,
  block: ConversationSegment,
  output: ConversationOutput,
  outsideProcess: OutsideProcess,
  inputActivity: AgentActivityEvent | undefined,
  sentActivity: AgentActivityEvent | undefined,
  lastLiveBlock: boolean,
) {
  const { ctx } = emit;
  let ops = emit.planRows(outsideProcess(output.rest));
  emit.activityEvent = initialSegmentActivity(ctx, turn, block, output, inputActivity);
  // A successful send closes its segment before the trailing silence.
  // Keep that empty tail with its proven A2A owner, not a new process.
  if (!emit.activityEvent && !block.live && output.silent && !output.stopReason && ops.length === 0) emit.activityEvent = sentActivity;
  const nextSentActivity = output.reply && emit.activityEvent?.direction === 'sent' ? emit.activityEvent : undefined;
  if (emit.activityEvent && lastLiveBlock) emit.activityEvent.live = true;
  const replyActivity = emit.activityEvent;
  // Failure and permission rows must remain discoverable without opening a historical A2A fold.
  if (activityMustStayVisible(block, turn, ctx)) emit.activityEvent = undefined;
  // The line stays outside the fold but its send folds into it: under that line the agent's own last words are
  // the bubble, ❌ a line with nothing under it (owner 2026-11-13, #2593). The send stays in the A2A row.
  const standIn = output.said && replyActivity && !emit.activityEvent ? output.said : undefined;
  if (standIn) ops = emit.planRows(outsideProcess(output.rest.filter(item => item.id !== standIn.id)));
  return { ops, replyActivity, standIn, sentActivity: nextSentActivity };
}

function emitConversationSteps(
  emit: TierEmitter, turn: TranscriptTurn, block: ConversationSegment, ops: EmitOp[], expanded: boolean, toggle: string,
): void {
  const { ctx, out } = emit;
  if (!expanded) return;
  const folds = [{ id: toggle, stored: !block.live }];
  const start = out.length;
  emit.emitOps(ops, turn.id, folds);
  if (!ctx.revealAllFolds && out.length > start) {
    // One bounded viewport owns all expanded process steps. Keep their existing renderers,
    // folding and measured seams inside it; the reply remains outside.
    const units = out.splice(start);
    const gapBefore = units[0].gapBefore;
    units[0] = { ...units[0], gapBefore: 0 };
    const id = `${block.id}:steps`;
    // The viewport is one row of the exchange its steps belong to: without their activity it would split the A2A fold
    // in two and stay open between the halves.
    out.push({ id, itemId: id, groupId: id, groupRole: 'solo', gapBefore,
      kind: 'conversation-process-steps', data: { id, live: block.live, units },
      children: units, conversationProcessOwner: emit.conversationOwner, conversationUtterance: emit.conversationOwner,
      ...(units[0].activityEvent ? { activityEvent: units[0].activityEvent } : {}) });
    emit.lastKind = 'conversation-process-steps';
  }
}

function emitConversationArtifacts(emit: TierEmitter, state: TurnEmission, block: ConversationSegment, hasReply: ChatMessage | null, artifacts: ReturnType<typeof activityArtifacts>): void {
  const { ctx } = emit;
  if (emit.activityEvent && !ctx.active) for (const item of block.items) state.artifactItems.add(item.id);
  state.hasArtifacts = artifacts.length > 0;
  for (const artifact of artifacts) emit.processItem(artifact, undefined, hasReply ? `${block.id}:head` : block.id);
}

function emitConversationOutput(
  emit: TierEmitter,
  state: TurnEmission,
  block: ConversationSegment,
  output: ConversationOutput,
  process: ConversationProcessRow,
  { standIn, replyActivity, ops }: ReturnType<typeof projectConversationSegment>,
  silentCopyText: string | undefined,
  steps: () => void,
): void {
  const { turn } = state;
  if (output.reply) {
    const reply = { ...(standIn ?? output.reply), conversationProcess: process,
      ...(block.fullReply ? { conversationFull: true } : {}) };
    state.replyRow = standIn
      ? emit.emitConversationReply(reply, [], steps, undefined, { output: output.reply, activity: replyActivity })
      : emit.emitConversationReply(reply, [], steps, replyActivity);
  } else if (!output.stopReason && ops.length > 0 && ops.every(op => op.kind === 'row' && op.item.kind === 'compaction')) {
    // A turn that only compacts is that one step, ❌ a header over it (owner 2026-11-30, option A).
    emit.emitOps(ops, turn.id);
  } else {
    emit.processItem({ kind: 'turn-process', ...process, turnId: turn.id,
      ...(output.silent ? { silent: true } : {}),
      ...(silentCopyText !== undefined ? { silentCopyText } : {}),
      ...(ops.length ? { withBody: true } : { placeholder: true }) });
    steps();
    if (output.stopReason) emit.processItem(output.stopReason);
  }
}

function conversationProcessRow(ctx: SegmentCtx, block: ConversationSegment, output: ConversationOutput, ops: EmitOp[]) {
  const idleMs = (block.live ? 0 : block.idleMs) + block.resumedIdleMs;
  const toggle = block.toggleId ?? processToggleId(block.id, block.live);
  return { id: block.id, toggleId: toggle, ...(block.live ? { live: true } : {}),
    startedAt: block.startedAt, endedAt: block.endedAt, ...(idleMs ? { idleMs } : {}), ...(block.live && ctx.pendingStarting?.() ? { starting: ctx.pendingStarting?.() } : {}), steps: output.steps.length,
    ...(ops.length ? {} : { empty: true }) };
}

type ConversationProcessRow = ReturnType<typeof conversationProcessRow>;

function emitConversationSegment(
  emit: TierEmitter,
  state: TurnEmission,
  block: ConversationSegment,
  output: ConversationOutput,
  projection: ReturnType<typeof projectConversationSegment>,
  lastBlock: boolean,
): void {
  const { ctx } = emit;
  const { turn, completionResult } = state;
  const { ops } = projection;
  const silentCopyText = output.silent && lastBlock && completionResult !== null ? completionResult : undefined;
  if (silentCopyText !== undefined) state.inlineCompletion = true;
  const artifacts = emit.activityEvent && !ctx.active ? activityArtifacts(block.items, state.turnOutputs, turn.id, block.id) : [];
  const emitArtifacts = () => emitConversationArtifacts(emit, state, block, output.reply, artifacts);
  if (!output.reply && emit.activityEvent && ops.length === 0) {
    emitArtifacts();
    emit.activityEvent = undefined;
    state.inlineCompletion = true;
    return;
  }
  const process = conversationProcessRow(ctx, block, output, ops);
  const toggle = process.toggleId;
  const expanded = ctx.revealAllFolds || turnProcessExpanded(block.live, ctx.isTurnProcessExpanded?.(toggle) ?? false);
  const steps = () => emitConversationSteps(emit, turn, block, ops, expanded, toggle);
  emit.conversationOwner = output.reply ? `${block.id}:head` : block.id;
  state.resultOwner = emit.conversationOwner;
  emitConversationOutput(emit, state, block, output, process, projection, silentCopyText, steps);
  emitArtifacts();
  emit.conversationOwner = undefined;
  emit.activityEvent = undefined;
}

function emitConversationBlocks(emit: TierEmitter, state: TurnEmission, lastTurn: boolean, outsideProcess: OutsideProcess): void {
  const { ctx } = emit;
  const { turn } = state;
  const live = ctx.active && lastTurn;
  const blocks = planConversationSegments(turn, live);
  let inputActivity: AgentActivityEvent | undefined;
  let sentActivity: AgentActivityEvent | undefined;
  for (const block of blocks) {
    closeConversationReply(emit, state);
    if (block.kind === 'input') {
      inputActivity = block.item.kind === 'message' ? incomingActivity(block.item as ChatMessage, ctx) ?? undefined : undefined;
      sentActivity = undefined;
      emit.activityEvent = inputActivity;
      state.resultOwner = undefined;
      emit.processItem(block.item);
      emit.activityEvent = undefined;
      continue;
    }
    const output = conversationOutput(block.items, block.live);
    const projection = projectConversationSegment(emit, turn, block, output, outsideProcess, inputActivity, sentActivity, live && block === blocks.at(-1));
    sentActivity = projection.sentActivity;
    emitConversationSegment(emit, state, block, output, projection, block === blocks.at(-1));
  }
}

function emitFoldedSegment(
  emit: TierEmitter,
  turn: TranscriptTurn,
  segment: ReturnType<typeof turnFoldView>['segments'][number],
  outsideProcess: OutsideProcess,
): void {
  const { ctx } = emit;
  // 先按语义折一遍,再看**剩几行**(owner 2026-09-06 截图:「过程 · 2 步」底下只有一句
  // 「2 个子智能体跑完了」—— 折叠套折叠;「过程 · 1 步」—— 一步也套了头)。
  const header = segment.header;
  // 不套头的那一段是平铺在外面的,和不折的一轮一样先剔掉别处已经画了的(卡片 / 改动汇总,#70 review)。
  const ops = emit.planRows(header ? segment.process : outsideProcess(segment.process));
  if (ops.length === 0 || !header) {
    // 一条都不剩就连头都不画 —— ❌ 别留一个点开是空的壳。
    // 跑着的那一段例外:agent 先说了一句、还没开始干活,过程还空着 —— 头占着位置等过程,❌ 撤掉再冒出来
    // (`placeholderTurnHeader`)。那句话就在它下面,头不带微光(见 `withBody`)。这一段还什么都没有
    // (在等人答提问、刚插了话)就不占:那时 agent 没在想(#124 review)。
    if (header?.live && segment.tail.length > 0) {
      emit.processItem({
        kind: 'turn-process',
        ...placeholderTurnHeader(header.id),
        turnId: turn.id,
        withBody: true,
      });
    }
    emit.emitOps(ops, turn.id);
  } else {
    const toggle = processToggleId(header.id, header.live);
    const expanded = ctx.revealAllFolds || turnProcessExpanded(header.live, ctx.isTurnProcessExpanded?.(toggle) ?? false);
    emit.processItem({
      kind: 'turn-process',
      id: header.id,
      toggleId: toggle,
      turnId: turn.id,
      ...(header.live ? { live: true as const } : {}),
      // 收起来时下面什么都看不见,头又是这一轮唯一的动静(#124 review)
      ...(expanded ? { withBody: true } : {}),
      ...(header.startedAt !== undefined ? { startedAt: header.startedAt } : {}),
      ...(header.endedAt !== undefined ? { endedAt: header.endedAt } : {}),
    });
    // 头里面照样按语义折成「跑了 N 条命令」,跑着时自己摊开的、跑完后人点开的都一样(owner 2026-10-16,
    // 推翻 10-02「点开就逐条摆」:跑着时「执行、执行、执行、执行」一直平铺)。只在头里摊平的话,同一轮里还会
    // 自相矛盾:最后一句话之前的平铺、之后的(尾巴,头外面)折着,agent 一开口,折好的那几行就摊开。
    if (expanded) emit.emitOps(ops, turn.id, [{ id: toggle, stored: !header.live }]);
  }
  emit.emitOps(emit.planRows(outsideProcess(segment.tail)), turn.id);
}

function emitFoldedTurn(emit: TierEmitter, turn: TranscriptTurn, fold: TurnFoldPlan, run: TurnFoldRun | undefined, outsideProcess: OutsideProcess): void {
  const { ctx } = emit;
  const view = turnFoldView(turn, fold, run, ctx.active, false);
  for (const item of view.leading) emit.processItem(item);
  for (const segment of view.segments) {
    emitFoldedSegment(emit, turn, segment, outsideProcess);
  }
}

function emitUnfoldedTurn(emit: TierEmitter, turn: TranscriptTurn, items: readonly ChatItem[], latestTurnId: string | undefined, outsideProcess: OutsideProcess): void {
  const { ctx } = emit;
  // 跑着、还没有可折的过程:头占位,插在人那句话之后(判断与手机会话页同一份,见 `pendingTurnHeader`)。
  // 不折叠的视图(单栏)只在一轮还什么都没有时画:那时它是这一轮唯一的动静,第一行内容一到就让位。
  const pending = pendingTurnHeader(turn, ctx.active, ctx.foldTurnProcess === true);
  if (pending) {
    emit.emitOps(emit.planRows(outsideProcess(items.slice(0, pending.at))), turn.id);
    emit.processItem({ kind: 'turn-process', ...pending.header, turnId: turn.id, ...(ctx.pendingStarting?.() ? { starting: ctx.pendingStarting?.() } : {}),
      ...(pending.at < items.length ? { withBody: true } : {}) });
    emit.emitOps(emit.planRows(outsideProcess(items.slice(pending.at))), turn.id);
  } else if (isLatestEmptyAgentTurn(turn, latestTurnId, ctx.active)) {
    for (const item of items.filter(itemIsUser)) emit.processItem(item);
    emit.processItem({ kind: 'turn-process', id: `${turn.id}:process`, turnId: turn.id,
      startedAt: turn.startedAt, endedAt: turn.endedAt, empty: true });
  } else {
    emit.emitOps(emit.planRows(outsideProcess(items)), turn.id);
  }
}

function emitChangeSummary(emit: TierEmitter, state: TurnEmission, turns: readonly TranscriptTurn[], turnIndex: number, absorbed: TierTurnPlan['absorbed']): FileChangeSummaryItem | null {
  const { ctx } = emit;
  const { turn, artifactItems, resultOwner } = state;
  let summary: FileChangeSummaryItem | null = null;
  if (!ctx.active) {
    let runEnd = turnIndex + 1;
    while (runEnd < turns.length && absorbed[runEnd]) runEnd++;
    const source = turns.slice(turnIndex, runEnd);
    summary = fileChangeSummary(artifactItems.size ? source.map(turn => ({ items: (turn.items as readonly ChatItem[]).filter(item => !artifactItems.has(item.id)) })) : source, turn.id);
    if (summary) emit.processItem(summary, undefined, resultOwner);
  }
  return summary;
}

function emitOpenOutputs(emit: TierEmitter, state: TurnEmission, summary: FileChangeSummaryItem | null): number {
  const { turn, turnOutputs, artifactItems, resultOwner } = state;
  // 这一轮交出来的东西(含被它并进来的后续轮):最后那条回复下面,一份一张卡;已在「已编辑」卡里的不再画一遍。
  const outputs = turnOutputs.filter(({ output, item }) => {
    const path = openedFilePath(output);
    return !artifactItems.has(item.id) && (!path || !isListedInSummary(summary, path));
  });
  outputs.forEach(({ output }, index) => {
    emit.processItem({
      kind: 'opened-output',
      id: `${turn.id}:output:${openedOutputKey(output)}`,
      turnId: turn.id,
      output,
      index,
      count: outputs.length,
    }, undefined, resultOwner);
  });

  return outputs.length;
}

function emitTurnOutcome(emit: TierEmitter, turn: TranscriptTurn): void {
  const { ctx } = emit;
  // A refused turn ends like a done one, but it is the turn a person most needs to step back from.
  // A turn stopped so the harness could take a new message draws nothing (owner 2026-11-27 05:35: not disclosed): no row,
  // so the messages on either side of it stay one group.
  if (!ctx.active && turn.outcome && (turn.outcome.kind !== 'done' || turn.outcome.reason === 'refusal')
    && !(turn.outcome.kind === 'cancelled' && turn.outcome.reason === 'interrupted_for_message')) {
    const prompt = turnPrompt(turn);
    emit.processItem({
      kind: 'turn-outcome',
      id: `${turn.id}:outcome`,
      turnId: turn.id,
      outcome: turn.outcome,
      ...(prompt ? { prompt: prompt.text, promptItemId: prompt.itemId } : {}),
      ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
      ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
    });
  }
}

function emitTierTurn(
  emit: TierEmitter,
  turns: readonly TranscriptTurn[],
  plan: TierTurnPlan,
  turnIndex: number,
  rewoundMarks: ReturnType<typeof prepareTierTurns>['rewoundMarks'],
): void {
  const { ctx } = emit;
  const { absorbed, hidden, turnItems, latestTurnId, foldPlans, foldRuns, opened, outsideProcess } = plan;
  const turn = turns[turnIndex];
  if (absorbed[turnIndex]) return;
  // A hidden agent response must not leave an orphan date/name/duration row.
  if (hidden[turnIndex] && turnItems[turnIndex].length === 0) return;
  emit.beginTurn(turn);

  const items = turnItems[turnIndex];
  if (emitTurnLead(emit, turn, items, hidden[turnIndex], latestTurnId)) return;

  const completionResult = completedTurnResult(turn, foldRuns.get(turnIndex), ctx.active);
  const fold = foldPlans[turnIndex];
  const state: TurnEmission = {
    turn, completionResult, inlineCompletion: false, resultOwner: undefined, replyRow: undefined, hasArtifacts: false,
    artifactItems: new Set(), turnOutputs: outputsOfRun(opened, turnIndex, absorbed),
  };
  if (ctx.agentConversation) emitConversationBlocks(emit, state, turnIndex === turns.length - 1, outsideProcess);
  else if (fold) emitFoldedTurn(emit, turn, fold, foldRuns.get(turnIndex), outsideProcess);
  else emitUnfoldedTurn(emit, turn, items, latestTurnId, outsideProcess);

  const summary = emitChangeSummary(emit, state, turns, turnIndex, absorbed);
  const outputs = emitOpenOutputs(emit, state, summary);
  state.hasArtifacts ||= summary !== null || outputs > 0;
  closeConversationReply(emit, state);

  if (completionResult !== null && !state.inlineCompletion) {
    emit.processItem({ kind: 'turn-completion', id: `${turn.id}:completion`, turnId: turn.id, text: completionResult }, undefined, state.resultOwner);
  }
  emitTurnOutcome(emit, turn);

  // Where the conversation was rewound: after everything the kept turn drew (its cards and outcome too).
  const rewound = rewoundMarks.get(turn.id);
  if (rewound) emit.processItem(rewound);
}

function emitTierStatus(emit: TierEmitter, prevKind: string | undefined): void {
  const { ctx, out } = emit;
  // 还在跑的后台任务 —— 同样只在 active 档发,贴在列表末尾(在「此刻的状态」那一行之上:
  // 会话出了状况时,最后一句该是那句状况)。
  const background = ctx.active ? ctx.backgroundTasks?.() : null;
  if (background) {
    emit.processItem({
      kind: 'background-tasks',
      // 只有一行,id 不随条目变:单子里多一条、少一条都是同一行在长短,❌ 换一行重挂。
      id: BACKGROUND_TASKS_ID,
      commands: background.commands,
      subagents: background.subagents,
      expanded: background.expanded,
    });
  }

  // 这条会话此刻的状态 —— 贴在整个列表**最后一行**（spec `session-always-openable`）。
  //
  // ⚠️ 只在 active 档发：那是最后一档，发在 committed 档会把它埋进历史中间。
  // ⚠️ 它不进转录条目，所以条件一消失这一行就消失 —— 装好引擎之后不会留下一句「没装」。
  const condition = ctx.active ? ctx.condition?.() : null;
  if (condition) {
    emit.processItem({
      kind: 'session-condition',
      // id 只按 code 走:同一种条件反复写入(重连风暴)落回同一行,❌ 不每次新增一条。
      id: `session-condition:${condition.code}`,
      ...condition,
      // prevKind covers the committed tier; out covers the active tier. A saved
      // provider session reference alone does not mean any history is visible.
      hasVisibleHistory: prevKind !== undefined || out.length > 0,
    });
  }
}

/**
 * Segment one tier (committed or activeTurn) into a flat RenderUnit[].
 *
 * `prevKind` is the kind of the last unit from the preceding tier (if any).
 * It is used to resolve the gapBefore of the first unit in this tier against
 * the cross-tier boundary seam. Omit for the committed tier (it is always
 * first).
 */
export function flattenTier(
  turns: readonly TranscriptTurn[],
  ctx: SegmentCtx,
  segmenters: Record<string, ItemSegmenter>,
  unitDefs?: Record<string, { margin?: Margin }>,
  prevKind?: string,
  prevDayKey?: string,
  previousConversation?: ChatMessage,
  previousActivity?: AgentActivityGroup,
  previousRow?: RenderUnit,
): RenderUnit[] {
  const prepared = prepareTierTurns(turns, ctx);
  turns = prepared.turns;
  const { sentReplyCalls, rewoundMarks } = prepared;
  const emit = new TierEmitter(ctx, segmenters, sentReplyCalls, unitDefs, prevKind, prevDayKey, previousRow);
  const { out } = emit;

  const plan = planTierTurns(turns, ctx, prevDayKey);
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
    emitTierTurn(emit, turns, plan, turnIndex, rewoundMarks);
  }
  emitTierStatus(emit, prevKind);
  return ctx.agentConversation ? foldActivityUnits(decorateConversationDensity(out, previousConversation), previousActivity) : out;
}

/** 一段连续工具调用的摘要行 id：锚在段首那一行上（段首不变，展开状态就跟着不丢）。 */
export function toolRunId(turnId: string, firstItemId: string): string {
  return `${turnId}:run:${firstItemId}`;
}

/**
 * 「丢弃」这一轮的 per-id 开关的 id。
 *
 * 与 `turnProcessId` 一样，它挂在**同一套**视图状态上（`viewState().isCollapsed`），
 * 只是换一个后缀分开命名空间 —— 于是收尾行那颗按钮只要带上 `data-collapse-id`，
 * 走的就是 ChatRoot 里既有的那条点击委派，不必再开一条通路，也不必让宿主接一个回调。
 */
/** 列表末尾那一行后台任务的 unit id。 */
export const BACKGROUND_TASKS_ID = 'background-tasks';
/** 那一行单子展开 / 收起的开关 id(走 ChatRoot 既有的 `data-collapse-id` 点击委派)。 */
export const BACKGROUND_TASKS_TOGGLE = `${BACKGROUND_TASKS_ID}:open`;

/** 单子里一条后台命令点开看整条命令的开关 id —— 同一套 per-id 开关,同一条 `data-collapse-id` 点击委派。 */
export function backgroundCommandToggleId(entryId: string): string {
  return `${BACKGROUND_TASKS_ID}:command:${entryId}`;
}

/** 给点开着的那几条命令标上 `open`(量高与画都读这一格);收着的原样不动。 */
export function markOpenCommands<T extends { id: string }>(commands: readonly T[], isOpen: (toggleId: string) => boolean): T[] {
  return commands.map((entry) => (isOpen(backgroundCommandToggleId(entry.id)) ? { ...entry, open: true } : entry));
}

/**
 * 后台单子此刻画成什么样:单子开着没有、哪几条命令点开着。单独成行(segment-ctx)与挂在回复上(ChatRoot)读这同一份,
 * ❌ 各算各的 —— 两边一旦差一格,同一张单子换个地方挂就量出不同的高。
 */
export function backgroundTasksView<T extends { commands: readonly { id: string }[] }>(sessions: T, isOpen: (toggleId: string) => boolean) {
  return { ...sessions, commands: markOpenCommands(sessions.commands, isOpen), expanded: isOpen(BACKGROUND_TASKS_TOGGLE) };
}

export function turnDiscardedId(turnId: string): string {
  return `${turnId}:discarded`;
}

/**
 * 「这一轮失败的原文详情」展开开关的 id(#5858)。
 *
 * 与 `turnDiscardedId` 同一套视图状态、只换一个后缀分命名空间 —— 于是收尾行那颗「详情」
 * 只要带上 `data-collapse-id`,走的就是 ChatRoot 里既有的那条点击委派,❌ 不新开通路、
 * 也不必让宿主接一个回调。它同时是 `measure()` 里 `ctx.expanded(id)` 读的那个 id:
 * **量高度与画内容读的是同一个开关**,否则行会长成一个高度与内容对不上的框。
 */
export function turnOutcomeDetailId(turnId: string): string {
  return `${turnId}:outcome-detail`;
}

// ── UnitsView ─────────────────────────────────────────────────────────────────

/**
 * Virtual two-tier concatenation of committedUnits + activeUnits.
 *
 * Never allocates a combined array — .at(i) routes by offset. ChatRoot
 * creates one per frame via makeUnitsView(committedUnits(), activeUnits()).
 */
export type UnitsView = {
  readonly length: number;
  at(i: number): RenderUnit | undefined;
};

// ── trailingDayKey ────────────────────────────────────────────────────────────

/**
 * The calendar day a tier ends on — i.e. what its successor should be seeded
 * with as `prevDayKey`.
 *
 * Walks back to the last turn that actually knows when it happened. `fallback`
 * (the day the tier *started* on) is returned when none of these turns carry a
 * clock, because a tier of replayed turns leaves the day context exactly as it
 * found it — it is silence, not a new day.
 */
export function trailingDayKey(
  turns: readonly TranscriptTurn[],
  fallback?: string,
  latestTurnId = turns.at(-1)?.id
): string | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].id !== latestTurnId && isEmptyAgentTurn(turns[i]) && !turns[i].items.some(itemIsUser)) continue;
    const startedAt = turns[i].startedAt;
    if (startedAt !== undefined) return localDayKey(startedAt);
  }
  return fallback;
}

/** Combine two flat arrays into an UnitsView without allocating a concat. */
export function makeUnitsView(committed: RenderUnit[], active: RenderUnit[]): UnitsView {
  const cl = committed.length;
  const continued = continuedActivityHeader(committed, active);
  return {
    length: cl + active.length,
    at(i) {
      return i === continued?.index ? continued.unit : i < cl ? committed[i] : active[i - cl];
    },
  };
}
