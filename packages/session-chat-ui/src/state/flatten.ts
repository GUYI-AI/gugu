import { readCommittedGroup, type CachePass } from './committed-groups';
import { decorateConversationDensity, lastConversationMessage } from './conversation-density';
import { conversationOutput } from './conversation-process';
import { sentMessagesOf } from './sent-replies';
import { turnOutputs } from './turn-outputs';
import { planConversationSegments } from './conversation-segments';
import { isSubagentChild, planEmitOps, prepareTierTurns, toolRunRow, type EmitOp, type TierPlanCache } from './flatten-tier-parts';
import { continuedActivityHeader, foldActivityUnits, hasUnconfirmedSend, incomingActivity, outgoingActivity, pendingActivity,
  type AgentActivityEvent, type AgentActivityGroup } from './agent-activity';
/**
 * Flatten committed and active turns independently. ChatRoot reuses committed units across streaming updates
 * and keys unchanged active rows so their measurements survive. UnitsView joins both tiers without copying.
 * prevKind resolves the seam gap. prevDayKey carries the calendar boundary so the active tier does not repeat it.
 * A day separator has its own row and id for measurement and navigation.
 */

import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { agentSendOf, turnInputs, type TurnInputs } from '@gugu/session-core/session-record/reply-process';
import { conversationGaps, resolveSeamGap } from '@session-chat/core/spacing';
import type { FoldGate, ItemSegmenter, Margin, RenderUnit, SegmentCtx } from '@session-chat/core/units';
import { hasConversationActions } from '@session-chat/components/rows/message/conversation-body';
import { stampGroupRoles, withUnitFields } from '@session-chat/core/units';
import { localDayKey } from '@session-chat/lib/day-boundary';
import type { ChatItem, ChatMessage, DaySeparatorItem, SyntheticItem, TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { fileChangeSummary, successfulFileDiff } from '@session-chat/state/file-change-summary';
import { collectOpenedOutputs, dedupeOpenedOutputs, type OpenedEntry } from '@session-chat/state/opened-outputs';
import { completedTurnResult, itemIsUser, pendingTurnHeader, placeholderTurnHeader, planTurnFoldRuns, turnFoldView, turnProcessExpanded, type TurnFoldPlan, type TurnFoldRun } from '@session-chat/state/turn-fold';
import { isEmptyAgentTurn } from './turn-visibility';
import { processHookNotice } from '@session-chat/lib/hook-notice';

export { lastConversationMessage } from './conversation-density';
export { planTurnFold, turnProcessId } from '@session-chat/state/turn-fold';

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
  return !!message.guguDelivery || isDeliveryEnvelope(message.text);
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

export type GroupPlanContext = Pick<SegmentCtx, 'active' | 'settled' | 'latestTurnId' | 'agentConversation' | 'foldTurnProcess'>;
export type DisplayTurnGroup = {
  turn: TranscriptTurn; items: ChatItem[]; hidden: boolean; latest: boolean; live: boolean; fold: TurnFoldPlan | null;
  foldRun?: TurnFoldRun; run: readonly TranscriptTurn[]; opened: OpenedEntry[]; openedItems: ReadonlySet<ChatItem>;
  rewound?: ChatItem; latestMember?: string;
};
export type GroupPlanCache = TierPlanCache & { groups: WeakMap<TranscriptTurn, DisplayTurnGroup> };
export function createGroupPlanCache(): GroupPlanCache {
  return { projections: new WeakMap(), joins: new WeakMap(), prepared: new WeakMap(), groups: new WeakMap() };
}

export function displayTurnGroups(input: readonly TranscriptTurn[], ctx: GroupPlanContext, prevDayKey?: string, cache?: GroupPlanCache) {
  const { turns, rewoundMarks } = prepareTierTurns(input, ctx, cache);
  const latestTurnId = ctx.latestTurnId ?? turns.at(-1)?.id;
  const hidden = turns.map(turn => !ctx.active && turn.id !== latestTurnId && isEmptyAgentTurn(turn));
  const turnItems: ChatItem[][] = turns.map((turn, index) => hidden[index]
    ? (turn.items as readonly ChatItem[]).filter(itemIsUser) : turn.items as ChatItem[]);

  // 连续折叠回合合并成一条(#4981),判据在 `planTurnFoldRuns`。
  const { folds: foldPlans, runs: foldRuns, absorbed } = planTurnFoldRuns(
    turns.map((turn, i) => turn.items === turnItems[i] ? turn : { ...turn, items: turnItems[i] } as TranscriptTurn),
    prevDayKey,
    ctx.foldTurnProcess === true && !ctx.agentConversation,
    ctx.active,
    ctx.agentConversation === true
  );

  const groups = [];
  for (let i = 0; i < turns.length;) {
    const turn = turns[i];
    let end = i + 1;
    while (end < turns.length && absorbed[end]) end++;
    const old = cache?.groups.get(turn);
    const latest = turn.id === latestTurnId, live = ctx.active && i === turns.length - 1;
    const latestMember = latestTurnId && turns.slice(i, end).some(t => t.id === latestTurnId) ? latestTurnId : undefined;
    if (old && old.run.length === end - i && old.run.every((member, offset) => member === turns[i + offset]) &&
      old.hidden === hidden[i] && old.live === live && old.latest === latest && old.latestMember === latestMember) {
      groups.push(old);
    } else {
      const run = turns.slice(i, end), entries = collectOpenedOutputs(run, { live: ctx.active }).flat();
      const group = { turn, items: turnItems[i], hidden: hidden[i], latest, live, latestMember, fold: foldPlans[i], foldRun: foldRuns.get(i), run,
        opened: dedupeOpenedOutputs(entries), openedItems: new Set(entries.map(entry => entry.item)), rewound: rewoundMarks.get(turn.id) };
      cache?.groups.set(turn, group);
      groups.push(group);
    }
    i = end;
  }
  return groups;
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
  segmenters: Readonly<Partial<Record<string, ItemSegmenter>>>,
  unitDefs?: Readonly<Partial<Record<string, { margin?: Margin }>>>,
  prevKind?: string,
  prevDayKey?: string,
  previousConversation?: ChatMessage,
  previousActivity?: AgentActivityGroup,
  previousRow?: RenderUnit,
): RenderUnit[] {
  const groups = displayTurnGroups(turns, ctx, prevDayKey);
  return projectTier(groups, ctx, segmenters, unitDefs, { kind: prevKind, day: prevDayKey,
    utterance: previousRow?.conversationUtterance, message: previousConversation }, previousActivity);
}

export type Seam = { kind?: string; day?: string; utterance?: string; message?: ChatMessage };
export type Segmenters = Parameters<typeof flattenTier>[2];
export type UnitDefs = Parameters<typeof flattenTier>[3];

export function projectTier(groups: readonly DisplayTurnGroup[], ctx: SegmentCtx, segmenters: Segmenters, unitDefs: UnitDefs,
  initial: Seam, previousActivity?: AgentActivityGroup, pass?: CachePass) {
  const units: RenderUnit[] = [];
  let activity = previousActivity !== undefined;
  let seam = initial;
  for (const group of groups) {
    const emitted = pass ? readCommittedGroup(group, ctx, segmenters, unitDefs, seam, pass, projectGroup) : projectGroup(group, ctx, segmenters, unitDefs, seam);
    for (const unit of emitted.units) {
      units.push(unit);
      activity ||= unit.activityEvent !== undefined;
    }
    seam = emitted.seam;
  }
  if (ctx.active) for (const unit of projectGroup(undefined, ctx, segmenters, unitDefs, seam).units) units.push(unit);
  return ctx.agentConversation && activity ? foldActivityUnits(units, previousActivity) : units;
}

function projectGroup(group: DisplayTurnGroup | undefined, ctx: SegmentCtx, segmenters: Segmenters, unitDefs: UnitDefs, seam: Seam) {
  const { kind: prevKind, day: prevDayKey } = seam;
  const out: RenderUnit[] = [];
  const marginOf = (k: string) => unitDefs?.[k]?.margin;

  // Track the kind of the last emitted unit for seam resolution.
  let lastKind = prevKind;
  // The calendar day the units emitted so far belong to. Seeded from the
  // preceding tier so the committed→active seam does not re-announce a day that
  // is already on screen.
  let lastDayKey = prevDayKey;
  let conversationOwner: string | undefined;
  /** The paragraph being emitted (a conversation segment): every row it draws says so (render-verify). */
  let paragraph: { id: string; open: boolean } | undefined;
  let activityEvent: AgentActivityEvent | undefined;
  // Incremental flattening carries the last utterance through the committed/live seam.
  let lastUtterance = seam.utterance;

  const processItem = (item: ChatItem | SyntheticItem, folds?: readonly FoldGate[], owner = conversationOwner): void => {
    if (isSubagentChild(item)) return;
    const hook = ctx.agentConversation ? processHookNotice(item as ChatItem) : null;
    if (hook) item = { kind: 'message', id: item.id, seq: 'seq' in item ? item.seq : undefined, role: 'assistant', text: hook.body, hookNotice: hook };
    const seg = segmenters[item.kind];
    if (!seg) return;
    const { chrome } = seg;
    const group = seg.segment(item, ctx);

    stampGroupRoles(group);
    if (group.length === 0) return;
    const activity = activityEvent ?? (ctx.agentConversation && item.kind === 'message' ? incomingActivity(item, ctx) : null);
    for (const unit of group) {
      if (owner) unit.conversationProcessOwner = owner;
      if (paragraph) unit.rvParagraph = paragraph;
      if (activity) unit.activityEvent = activity;
      if (ctx.revealAllFolds && folds) unit.folds = folds;
      if (chrome) unit.chrome ??= chrome;
    }

    stampSpacing(item, group, owner);
    lastKind = group[group.length - 1].kind;
    out.push(...group);
  };

  function stampSpacing(item: ChatItem | SyntheticItem, group: RenderUnit[], owner: string | undefined) {
    if (lastKind !== undefined) group[0].gapBefore = resolveSeamGap(lastKind, group[0].kind, marginOf);
    if (ctx.agentConversation) {
      const startsUtterance = item.kind === 'turn-process' || (item.kind === 'message' && item.role === 'user');
      const utterance = owner ?? (startsUtterance ? item.id : undefined);
      if (utterance && lastUtterance) {
        group[0].gapBefore = conversationGaps(ctx.phone, ctx.messageDensity)[lastUtterance === utterance ? 'block' : 'utterance'];
      }
      if (utterance) for (const u of group) u.conversationUtterance = utterance;
      lastUtterance = utterance;
    }

  }

  /** 正在发的这一轮:agent 说出去的话发到哪,要看它当时在回哪一条投递(`agentSendOf`)。整轮只读一遍(`turnInputs`)。 */
  let sendInputs: TurnInputs | undefined;

  /**
   * 对话布局里一轮的回复(owner 0 号图):名字 + 过程行一行,过程展开的步骤在它下面,气泡在最下面 ——
   * ❌ 气泡先画、步骤挂在气泡底下。这一轮每条输出(message_send 发出去的也是)各自一个气泡,同一个名字下面排着。
   */
  const emitConversationReply = (reply: ChatMessage, sent: readonly ChatMessage[], steps: () => void, bodyActivity = activityEvent,
    folded?: { output: ChatMessage; activity: AgentActivityEvent | undefined }, beforeBody?: () => void): RenderUnit | undefined => {
    const processActivity = activityEvent;
    const head = `${reply.conversationProcess?.id ?? reply.id}:head`;
    // 头不带正文:话只在气泡里画一次(找、复制、计数都只见一份)。
    processItem({ ...reply, id: head, text: '', attachments: undefined, conversationPart: 'head' });
    steps();
    beforeBody?.();
    // 时间、复制那一行只给收了口那一轮的最后一句(设计稿 0 号「轮次结束且有正文才出 tail」);中途的气泡不带(owner 10-28)。
    const tail = !reply.conversationProcess?.live;
    activityEvent = bodyActivity;
    let tailRow: RenderUnit | undefined;
    for (const output of [...sent, reply]) {
      const start = out.length;
      processItem({ ...output, conversationProcess: undefined, conversationPart: 'body', conversationHead: head, ...(tail && output === reply ? { conversationTail: true } : {}) });
      if (tail && output === reply && out.length > start) tailRow = out.at(-1);
    }
    if (folded) {
      activityEvent = folded.activity;
      processItem({ ...folded.output, conversationProcess: undefined, conversationPart: 'body', conversationHead: head });
    }
    activityEvent = processActivity;
    return tailRow;
  };

  const planRows = (rows: readonly ChatItem[]): EmitOp[] => planEmitOps(rows, ctx.agentConversation);

  /** 发出排好的单元。一句折叠展开(同一把 ViewState 开关)时在摘要行下面还原成原始行。 */
  const emitOps = (ops: readonly EmitOp[], turnId: string, folds: readonly FoldGate[] = []): void => {
    for (const op of ops) {
      if (op.kind === 'row') {
        // agent 经 message_send / session_message 说的话:画成它说的话、标明发到了哪里,❌ 一行「调用了 MCP 工具」。
        const send = !ctx.agentConversation && 'toolCallId' in op.item ? agentSendOf(op.item as TranscriptItem, sendInputs) : null;
        processItem(send
          ? { kind: 'agent-send', id: op.item.id, turnId, send, status: (op.item as { status?: string }).status === 'running' ? 'running' : 'done', ...sentMessagesOf(op.item as TranscriptItem) }
          : op.item, folds);
        continue;
      }
      const runId = toolRunId(turnId, op.rows[0].id);
      const expanded = ctx.revealAllFolds || ctx.isTurnProcessExpanded?.(runId);
      processItem(toolRunRow(op.rows, runId, turnId, ctx), folds);
      if (expanded) {
        for (const row of op.rows) processItem(row, [...folds, { id: runId, stored: true }]);
      }
    }
  };

  // Opened outputs use a card only after completion; their steps remain visible inside a folded process.
  if (group) emitTurn(group);
  else emitStatus();
  if (ctx.agentConversation) decorateConversationDensity(out, seam.message);
  return { units: out, seam: { kind: lastKind, day: lastDayKey, utterance: lastUtterance,
    message: (ctx.agentConversation && lastConversationMessage(out)) || seam.message } };

  function emitTurnLead(turn: TranscriptTurn, items: readonly ChatItem[], concealed: boolean, latest: boolean): boolean {
    // A hidden agent response must not leave an orphan date, name or duration row.
    if (concealed && !items.length) return false;
    sendInputs = turnInputs(turn);
    // A turn without a start time supplies no evidence about the calendar.
    if (turn.startedAt !== undefined) {
      const dayKey = localDayKey(turn.startedAt);
      if (dayKey !== lastDayKey) {
        lastDayKey = dayKey;
        processItem({ kind: 'day-separator', id: `${turn.id}:day`, startedAt: turn.startedAt });
      }
    }
    if (concealed) {
      for (const item of items) processItem(item);
      return false;
    }
    if (!ctx.active && latest && isEmptyAgentTurn(turn) && items.every(itemIsUser)) {
      items.forEach((item) => processItem(item));
      const last = items.at(-1);
      activityEvent = last?.kind === 'message' ? incomingActivity(last, ctx) ?? undefined : undefined;
      if (!activityEvent && turn.outcome) processItem({ kind: 'turn-process', id: `${turn.id}:process`, turnId: turn.id,
        startedAt: turn.startedAt, endedAt: turn.endedAt, empty: true });
      activityEvent = undefined;
      return false;
    }
    return true;
  }

  function emitTurn({ turn, items, hidden, latest, live, fold, foldRun, run, opened, openedItems, rewound }: DisplayTurnGroup) {
    if (!emitTurnLead(turn, items, hidden, latest)) return;
    const completionResult = completedTurnResult(turn, foldRun, ctx.active);
    const outsideProcess = (rows: readonly ChatItem[]) => rows.filter(item => !openedItems.has(item) && (ctx.active || !successfulFileDiff(item)));
    let inlineCompletion = false;
    let resultOwner: string | undefined;
    let replyRow: RenderUnit | undefined;
    let hasArtifacts = false;
    const closeReply = () => {
      const reply = replyRow?.data as ChatMessage | undefined;
      if (hasArtifacts && replyRow && reply && hasConversationActions(reply)) {
        replyRow.data = { ...reply, conversationActionsMoved: true };
        activityEvent = replyRow.activityEvent;
        processItem({ kind: 'turn-completion', id: `${reply.id}:actions`, turnId: turn.id, text: reply.text, reply },
          undefined, resultOwner);
        activityEvent = undefined;
      }
      replyRow = undefined;
      hasArtifacts = false;
    };
    const artifactItems = new Set<string>(), turnOutputsOpened = opened;
    const allChanges = ctx.active ? null : fileChangeSummary(run, turn.id);
    let emittedTurnOutputs = false;
    const emitTurnOutputs = () => {
      if (emittedTurnOutputs) return;
      emittedTurnOutputs = true;
      const outputs = turnOutputs(run.flatMap(part => part.items as readonly ChatItem[]),
        turnOutputsOpened, allChanges, turn.id, turn.id, ctx.active, turn.outcome?.kind === 'cancelled');
      if (outputs) processItem(outputs);
    };
    if (ctx.agentConversation) emitConversation();
    else if (fold) emitFolded(fold);
    else emitUnfolded();
    emitArtifactsAndCompletion();
    emitOutcome();
    // Place the rewind marker after the kept turn's cards and outcome.
    if (rewound) processItem(rewound);

    function emitConversation() {
      type ConversationSegment = Extract<ReturnType<typeof planConversationSegments>[number], { kind: 'segment' }>;
      const blocks = planConversationSegments(turn, live);
      let inputActivity: AgentActivityEvent | undefined;
      let sentActivity: AgentActivityEvent | undefined;
      for (const block of blocks) {
        closeReply();
        if (block.kind === 'input') {
          inputActivity = block.item.kind === 'message' ? incomingActivity(block.item as ChatMessage, ctx) ?? undefined : undefined;
          sentActivity = undefined;
          activityEvent = inputActivity;
          resultOwner = undefined; processItem(block.item); activityEvent = undefined; continue;
        }
        emitSegment(block);
      }

      function projectActivity(block: ConversationSegment, output: ReturnType<typeof conversationOutput>, ops: EmitOp[]) {
        activityEvent = output.reply
          ? outgoingActivity(output.reply.id.replace(/:sent:[^:]+$/, ''), output.reply.sentAddresses, ctx,
            output.reply.sentAttachments?.length ? new Set(output.reply.sentAttachments.map(file => file.messageId)).size : 1,
            /:sent:([^:]+)$/.exec(output.reply.id)?.[1]) ?? undefined
          : pendingActivity(block.items as TranscriptItem[], sendInputs!, ctx) ?? inputActivity;
        // A successful send closes its segment before the trailing silence.
        // Keep that empty tail with its proven A2A owner, not a new process.
        if (!activityEvent && !block.live && output.silent && !output.stopReason && ops.length === 0) activityEvent = sentActivity;
        sentActivity = output.reply && activityEvent?.direction === 'sent' ? activityEvent : undefined;
        if (activityEvent && live && block === blocks.at(-1)) activityEvent.live = true;
        const replyActivity = activityEvent;
        if (keepsProcessOutsideFold(block, replyActivity)) activityEvent = undefined;
        // The line stays outside the fold but its send folds into it: under that line the agent's own last words are
        // the bubble, ❌ a line with nothing under it (owner 2026-11-13, #2593). The send stays in the A2A row.
        const standIn = output.said && replyActivity && !activityEvent ? output.said : undefined;
        return { replyActivity, standIn };
      }

      // Failure and permission rows must remain discoverable without opening a historical A2A fold. A send folds its
      // process once the run has moved past it; while the turn still ends on it, the process is what the viewer
      // watches — whoever the send names, and while the send is still in flight — so only the send goes into the
      // activity row. A segment that is nothing but the send has no process to keep. A run an agent's delivery started
      // is the same: while it runs, its process stays out of the delivery's fold; it folds in once the turn ends.
      function keepsProcessOutsideFold(block: ConversationSegment, event: AgentActivityEvent | undefined) {
        return mustStayVisible(block) || (live && block === blocks.at(-1) && event !== undefined
          && (event.direction === 'received' || event.toViewer === true || block.items.some(item => item.kind !== 'mcp-tool-call')));
      }

      function mustStayVisible(block: ConversationSegment) {
        return hasUnconfirmedSend(block.items as TranscriptItem[], sendInputs!) || block.items.some(item =>
          ('status' in item && item.status === 'error') || ('toolCallId' in item && ctx.pendingToolCallIds().has(item.toolCallId)));
      }

      function emitSegment(block: ConversationSegment) {
        const output = conversationOutput(block.items, block.live);
        let ops = planRows(outsideProcess(output.rest));
        const { replyActivity, standIn } = projectActivity(block, output, ops);
        if (standIn) ops = planRows(outsideProcess(output.rest.filter(item => item.id !== standIn.id)));
        const silentCopyText = output.silent && block === blocks.at(-1) && completionResult !== null ? completionResult : undefined;
        if (silentCopyText !== undefined) inlineCompletion = true;
        const owner = output.reply ? `${block.id}:head` : block.id;
        const summary = activityEvent && !ctx.active ? fileChangeSummary([{ items: block.items }], turn.id) : null;
        const outputs = turnOutputs(block.items, turnOutputsOpened, summary ?? allChanges, turn.id, block.id, live, turn.outcome?.kind === 'cancelled');
        // A reply to the viewer is folded because its text is in the group. Its outputs stay on the session page: right
        // under the folded line, and where every reply has them once it is open — under the process line, above the bubble.
        const emitOutputs = () => {
          if (!outputs) return;
          const start = out.length;
          processItem(outputs, undefined, owner);
          if (activityEvent?.toViewer) for (const unit of out.slice(start)) unit.activityPinned = true;
        };
        const emitArtifacts = () => {
          if (activityEvent && !ctx.active) for (const item of block.items) artifactItems.add(item.id);
          if (summary) processItem({ ...summary, id: `${block.id}:file-changes` }, undefined, owner);
          hasArtifacts = summary !== null;
        };
        if (!output.reply && activityEvent && !ops.length) {
          emitOutputs();
          emitArtifacts();
          activityEvent = undefined;
          inlineCompletion = true;
          return;
        }
        const toggle = block.toggleId ?? processToggleId(block.id, block.live);
        const process = processHeader();

        function processHeader() {
          const idleMs = (block.live ? 0 : block.idleMs) + block.resumedIdleMs;
          const starting = block.live ? ctx.pendingStarting?.() : undefined;
          return { id: block.id, toggleId: toggle, ...(block.live ? { live: true } : {}),
            startedAt: block.startedAt, endedAt: block.endedAt, ...(idleMs ? { idleMs } : {}),
            ...(starting ? { starting } : {}), steps: output.steps.length, ...(ops.length ? {} : { empty: true }) };
        }
        const expanded = ops.length > 0 && (ctx.revealAllFolds || turnProcessExpanded(block.live, ctx.isTurnProcessExpanded?.(toggle) ?? false));
        const steps = () => {
          if (!expanded) return;
          const folds = [{ id: toggle, stored: !block.live }];
          const start = out.length;
          emitOps(ops, turn.id, folds);
          if (!ctx.revealAllFolds && out.length > start) {
            // One bounded viewport owns all expanded process steps. Keep their existing renderers,
            // folding and measured seams inside it; the reply remains outside.
            const units = out.splice(start);
            const gapBefore = units[0].gapBefore;
            units[0] = withUnitFields(units[0], { gapBefore: 0 });
            const id = `${block.id}:steps`;
            // The viewport is one row of the exchange its steps belong to: without their activity it would split the A2A fold
            // in two and stay open between the halves.
            out.push({ id, itemId: id, groupId: id, groupRole: 'solo', gapBefore, ...(paragraph ? { rvParagraph: paragraph } : {}),
              kind: 'conversation-process-steps', data: { id, live: block.live, units },
              children: units, conversationProcessOwner: conversationOwner, conversationUtterance: conversationOwner,
              ...(units[0].activityEvent ? { activityEvent: units[0].activityEvent } : {}) });
            lastKind = 'conversation-process-steps';
          }
        };
        conversationOwner = output.reply ? `${block.id}:head` : block.id;
        resultOwner = conversationOwner;
        paragraph = { id: block.id, open: block.live };
        emitBody();
        emitArtifacts();
        paragraph = undefined;
        conversationOwner = undefined;
        activityEvent = undefined;

        function emitBody() {
          if (output.reply) {
            const reply = { ...(standIn ?? output.reply), conversationProcess: process,
              ...(block.fullReply ? { conversationFull: true } : {}) };
            replyRow = standIn
              ? emitConversationReply(reply, [], steps, undefined, { output: output.reply, activity: replyActivity }, emitOutputs)
              : emitConversationReply(reply, [], steps, replyActivity, undefined, emitOutputs);
          } else if (!output.stopReason && ops.length > 0 && ops.every(op => op.kind === 'row' && op.item.kind === 'compaction')) {
            // A turn that only compacts is that one step, ❌ a header over it (owner 2026-11-30, option A).
            emitOps(ops, turn.id);
            emitOutputs();
          } else {
            processItem({ kind: 'turn-process', ...process, turnId: turn.id,
              ...(output.silent ? { silent: true } : {}),
              ...(silentCopyText !== undefined ? { silentCopyText } : {}),
              ...(ops.length ? { withBody: true } : { placeholder: true }) });
            steps();
            emitOutputs();
            if (output.stopReason) processItem(output.stopReason);
          }
        }
      }
    }

    function emitFolded(fold: TurnFoldPlan) {
      const view = turnFoldView(turn, fold, foldRun, ctx.active, false);
      for (const item of view.leading) processItem(item);
      for (const [index, segment] of view.segments.entries()) {
        // 先按语义折一遍,再看**剩几行**(owner 2026-09-06 截图:「过程 · 2 步」底下只有一句
        // 「2 个子智能体跑完了」—— 折叠套折叠;「过程 · 1 步」—— 一步也套了头)。
        const header = segment.header;
        // 不套头的那一段是平铺在外面的,和不折的一轮一样先剔掉别处已经画了的(卡片 / 改动汇总,#70 review)。
        const ops = planRows(header ? segment.process : outsideProcess(segment.process));
        if (ops.length === 0 || !header) {
          // 一条都不剩就连头都不画 —— ❌ 别留一个点开是空的壳。
          // 跑着的那一段例外:agent 先说了一句、还没开始干活,过程还空着 —— 头占着位置等过程,❌ 撤掉再冒出来
          // (`placeholderTurnHeader`)。那句话就在它下面,头不带微光(见 `withBody`)。这一段还什么都没有
          // (在等人答提问、刚插了话)就不占:那时 agent 没在想(#124 review)。
          if (header?.live && segment.tail.length > 0) {
            processItem({
              kind: 'turn-process',
              ...placeholderTurnHeader(header.id),
              turnId: turn.id,
              withBody: true,
            });
          }
          emitOps(ops, turn.id);
        } else {
          const toggle = processToggleId(header.id, header.live);
          const expanded = ctx.revealAllFolds || turnProcessExpanded(header.live, ctx.isTurnProcessExpanded?.(toggle) ?? false);
          processItem({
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
          if (expanded) emitOps(ops, turn.id, [{ id: toggle, stored: !header.live }]);
        }
        if (index === view.segments.length - 1) emitTurnOutputs();
        emitOps(planRows(outsideProcess(segment.tail)), turn.id);
      }
    }

    function emitUnfolded() {
      // 跑着、还没有可折的过程:头占位,插在人那句话之后(判断与手机会话页同一份,见 `pendingTurnHeader`)。
      // 不折叠的视图(单栏)只在一轮还什么都没有时画:那时它是这一轮唯一的动静,第一行内容一到就让位。
      const pending = pendingTurnHeader(turn, ctx.active, ctx.foldTurnProcess === true);
      const emitBody = (body: readonly ChatItem[]) => {
        const reply = body.findLastIndex(item => item.kind === 'message' && item.role === 'assistant');
        emitOps(planRows(outsideProcess(reply < 0 ? body : body.slice(0, reply))), turn.id);
        emitTurnOutputs();
        if (reply >= 0) emitOps(planRows(outsideProcess(body.slice(reply))), turn.id);
      };
      if (pending) {
        emitOps(planRows(outsideProcess(items.slice(0, pending.at))), turn.id);
        processItem({ kind: 'turn-process', ...pending.header, turnId: turn.id, ...(ctx.pendingStarting?.() ? { starting: ctx.pendingStarting() } : {}),
          ...(pending.at < items.length ? { withBody: true } : {}) });
        emitBody(items.slice(pending.at));
      } else if (!ctx.active && latest && isEmptyAgentTurn(turn)) {
        for (const item of items.filter(itemIsUser)) processItem(item);
        processItem({ kind: 'turn-process', id: `${turn.id}:process`, turnId: turn.id,
          startedAt: turn.startedAt, endedAt: turn.endedAt, empty: true });
      } else {
        emitBody(items);
      }
    }

    function emitArtifactsAndCompletion() {
      if (!ctx.agentConversation) emitTurnOutputs();
      const summary = artifactItems.size
        ? fileChangeSummary(run.map(part => ({ items: (part.items as readonly ChatItem[]).filter(item => !artifactItems.has(item.id)) })), turn.id)
        : allChanges;
      if (summary) processItem(summary, undefined, resultOwner);
      hasArtifacts ||= summary !== null;
      closeReply();

      if (completionResult !== null && !inlineCompletion) {
        processItem({ kind: 'turn-completion', id: `${turn.id}:completion`, turnId: turn.id, text: completionResult }, undefined, resultOwner);
      }

    }

    function emitOutcome() {
      // A refused turn ends like a done one, but it is the turn a person most needs to step back from.
      // A turn stopped so the harness could take a new message draws nothing (owner 2026-11-27 05:35: not disclosed): no row,
      // so the messages on either side of it stay one group.
      if (!ctx.active && turn.outcome && (turn.outcome.kind !== 'done' || turn.outcome.reason === 'refusal')
        && !(turn.outcome.kind === 'cancelled' && turn.outcome.reason === 'interrupted_for_message')) {
        const prompt = turnPrompt(turn);
        processItem({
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
  }

  function emitStatus() {
    // 还在跑的后台任务 —— 同样只在 active 档发,贴在列表末尾(在「此刻的状态」那一行之上:
    // 会话出了状况时,最后一句该是那句状况)。
    const background = ctx.active ? ctx.backgroundTasks?.() : null;
    if (background) {
      processItem({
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
      processItem({
        kind: 'session-condition',
        // id 只按 code 走:同一种条件反复写入(重连风暴)落回同一行,❌ 不每次新增一条。
        id: `session-condition:${condition.code}`,
        ...condition,
        // prevKind covers committed history; out covers the active tier.
        // A saved provider session reference alone does not mean any history is visible.
        hasVisibleHistory: prevKind !== undefined || out.length > 0,
      });
    }
  }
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

/**
 * 「这一轮失败的原文详情」展开开关的 id(#5858)。
 *
 * 用视图状态（`viewState`）、带一个后缀分命名空间 —— 于是收尾行那颗「详情」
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

// ── announcedDayKey ─────────────────────────────────────────────────────────

/**
 * The calendar day a tier last announced: what its successor is seeded with as `prevDayKey`.
 *
 * Read off the rows: the day of the last day separator among them. It cannot be read off the turns, since a turn can
 * be in a tier without announcing its day (joined to the turn before it, hidden, or without a clock), and the next
 * tier must announce a day exactly when the rows above it have not. `fallback` is the day the tier started on, for a
 * tier that announced none: it leaves the day as it found it.
 */
export function announcedDayKey(units: readonly RenderUnit[], fallback?: string): string | undefined {
  for (let i = units.length - 1; i >= 0; i--) {
    const unit = units[i];
    if (unit.kind === 'day-separator') return localDayKey((unit.data as DaySeparatorItem).startedAt);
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
