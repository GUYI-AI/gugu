/** @jsxImportSource solid-js */
/**
 * compaction —— 上下文压缩的界线（spec `session-history-replay`）。
 *
 * # 它要回答的问题
 *
 * 压缩之后，agent 那边留下的是一份摘要，不是原文。界面上如果什么都不标，
 * 「它读过我上面说的话」与「它只读过一段摘要」长得一模一样，用户没有任何依据判断
 * 该不该把上面的话再说一遍。合同原话：截断与失败都要留下**可诊断**的痕迹。
 *
 * # 两种画法
 *
 * 对话布局（`agentConversation`）里，压缩是这一轮过程里的**一步**（#2587，owner 2026-11-13：
 * 「接续之前气泡段落」），`compactionStepUnitDef`：「已压缩上下文 · 64k → 6.5k」，展开是 agent
 * 留下的那份摘要；在跑时「正在压缩上下文… 4s」。只有压缩的一轮就只有这一步，没有空的轮头
 * （owner 2026-11-30 选 A）。失败的那次单独成一道界，带原因和「重试」（再发一次 `/compact`）。
 * 经典布局照旧一道界（`compactionUnitDef`）。
 *
 * # 数字
 *
 * `preTokens → postTokens` 是用户判断"丢了多少原文"的唯一依据，拿到就写进那一步的标签；
 * 拿不到（RFD 那条通道不给）就只写「已压缩上下文」。
 *
 * # 来源：认 `_meta`，不认文案
 *
 * 喂这条行的是适配器挂在合成 tool call 上的 `_meta.contextCompaction`
 * （`claude-agent-acp` 自己的类型注释写明它 provider-neutral），以及 ACP
 * `session-compaction` RFD 的 `compaction_update`（今天 claude 适配器与 codex 桥走这条）。
 * ❌ 别改成去匹配 `"Compact conversation"` 这类标题文案 —— 那是供应商的措辞，改一次就静默失灵。
 */
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { MeasureCtx } from '@session-chat/core/define';
import { readableLabel, rowTranslator } from '../readable-label';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator, type ChatTranslator } from '@session-chat/localization';
import type { TranscriptCompaction } from '@gugu/session-core/acp';
import { formatTokenCount } from '@gugu/session-shared/format';
import { formatElapsed } from '@session-chat/lib/format-elapsed';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useViewShown } from '@session-chat/view-visibility';
import { CollapseHeader } from '@session-chat/components/primitives/CollapseHeader';
import { ConversationTextBody, conversationTextBodyHeight, conversationTextKey } from '../message/ConversationNarration';
import { runLogType } from '../message/conversation-body';
import { boundaryAction, boundaryLabel, boundaryRow, boundaryRule } from './boundary.css';
import { turnProcessRow } from '../turn-process/turn-process.css';

/**
 * 行高（px）。与日界行同一个解剖：发丝线居中，标签 16px 行高上下各留 4px。
 *
 * ⚠️ 改这个值必须同时改 `boundary.css.ts` 里标签的 `line-height`，
 * 否则标签会被行根静静裁掉而高度契约仍然吻合。
 */
const COMPACTION_ROW_H = 24;

/** 75888 → `76k`。压缩前后动辄几万,原样铺出来读不出量级差;千/兆的进位判据与消息区其它地方同一份。 */
function formatTokens(n: number): string {
  return formatTokenCount(n);
}

/** Presentation only. A missing final update is neither a success nor a retryable failure. */
type CompactionRow = Omit<TranscriptCompaction, 'status'> & { status: TranscriptCompaction['status'] | 'historical' };

/** The step's words. `elapsed` only while it runs. */
function compactionStepLabel(data: CompactionRow, translate: ChatTranslator, elapsed?: string | null): string {
  if (data.status === 'historical') return translate('transcript.compactionHistory');
  if (data.status === 'in_progress') return elapsed ? `${translate('transcript.compacting')} ${elapsed}` : translate('transcript.compacting');
  const label = translate(data.trigger === 'idle' ? 'transcript.compactedWhileIdleStep' : 'transcript.compactedStep');
  return data.preTokens !== undefined && data.postTokens !== undefined
    ? translate('transcript.compactionTokens', { label, before: formatTokens(data.preTokens), after: formatTokens(data.postTokens) })
    : label;
}

function compactionLabel(data: CompactionRow, translate: ChatTranslator): string {
  switch (data.status) {
    case 'historical':
      return translate('transcript.compactionHistory');
    case 'in_progress':
      return translate('transcript.compacting');
    case 'failed':
      // The harness's reason stays in the title (`detail`): user copy never splices a raw failure (user-copy-leak check).
      return translate('transcript.compactionFailed');
    default:
      // #3005 Claude Code's own wording for the same event, so the row reads the same as in its terminal.
      return translate(data.trigger === 'idle' ? 'transcript.compactedWhileIdle' : 'transcript.compacted');
  }
}

function boundaryLayout(data: CompactionRow, ctx: MeasureCtx) {
  const translate = rowTranslator(ctx);
  const actions = data.status === 'failed' ? readableLabel(translate('transcript.compactionRetry'), ctx).width + 10 : 0;
  return readableLabel(compactionLabel(data, translate), ctx, ctx.width - 20 - actions, 12, 18);
}

export const compactionUnitDef = defineUnit<CompactionRow, { rowH: number }>({
  kind: 'compaction',
  // 与日界行同一档呼吸：它也是一个分节符。
  margin: { top: 16, bottom: 12 },
  vars: { rowH: COMPACTION_ROW_H },

  measure(data, ctx, vars_) { return Math.max(vars_.rowH, boundaryLayout(data, ctx).height + 6); },

  Render(props) {
    const translate = useChatTranslator();
    const commands = useCommands();
    const layout = () => boundaryLayout(props.data, props.ctx.measureCtx!());
    const label = () => compactionLabel(props.data, translate);

    /** 悬停详情。每一格都可能缺（RFD 那条通道一个数都不给），缺了就不占位。 */
    const detail = (): string | undefined => {
      const d = props.data;
      const parts: string[] = [];
      if (d.trigger) parts.push(d.trigger === 'manual' ? '/compact' : d.trigger === 'idle' ? 'idle' : 'auto');
      if (d.preTokens !== undefined && d.postTokens !== undefined) {
        parts.push(`${formatTokens(d.preTokens)} → ${formatTokens(d.postTokens)}`);
      }
      if (d.durationMs !== undefined) parts.push(`${Math.round(d.durationMs / 1000)}s`);
      if (d.error) parts.push(d.error);
      return parts.length > 0 ? parts.join(translate('metadata.separator')) : undefined;
    };

    return (
      <div
        data-slot="compaction"
        data-status={props.data.status}
        // 读屏按分节读 —— 与日界行同一种语义。
        role="separator"
        aria-label={label()}
        // 标签窄时会收成省略号(boundary.css.ts),title 先给整句,再给排查细节。
        title={[label(), detail()].filter(Boolean).join('\n')}
        class={boundaryRow}
        style={{ height: `${Math.max(props.vars.rowH, layout().height + 6)}px` }}
      >
        <span data-slot="compaction-rule" aria-hidden="true" class={boundaryRule} />
        <span data-slot="compaction-label" class={boundaryLabel} style={{ 'flex-shrink': 0, width: `${Math.min(layout().width, props.ctx.measureCtx!().width - 20)}px` }}>
          {layout().text}
        </span>
        <Show when={props.data.status === 'failed'}>
          <button type="button" data-slot="compaction-retry" class={boundaryAction} onClick={() => commands().onRetryCompaction?.()}>
            {translate('transcript.compactionRetry')}
          </button>
        </Show>
        <span data-slot="compaction-rule" aria-hidden="true" class={boundaryRule} />
      </div>
    );
  },
});

const summaryOf = (data: CompactionRow) => ({ kind: 'message' as const, id: data.id, role: 'assistant' as const, text: data.summary });
/** Its label is a tally's label; the summary starts where the label's words do (chevron 12 + gap 8). */
const stepType = (ctx: MeasureCtx | undefined) => { const { stats, rowPadY } = runLogType(ctx?.theme.layout?.phone); return { ...stats, height: stats.lineHeight + 2 * rowPadY, inset: STEP_WORDS_X, padBottom: rowPadY }; };
const STEP_WORDS_X = 20;
const hasSummary = (data: CompactionRow) => data.status === 'completed' && !!data.summary.trim();

/** A compaction as a step of the turn's process (conversation layout): its label, and the summary it leaves behind. */
export const compactionStepUnitDef = defineUnit<CompactionRow, Record<string, never>>({
  kind: 'compaction-step', margin: { top: 0, bottom: 0 }, vars: {},
  measure: (data, ctx) => stepType(ctx).height + conversationTextBodyHeight(summaryOf(data), ctx, hasSummary(data), stepType(ctx), stepType(ctx).padBottom),
  Render(props) {
    const translate = useChatTranslator();
    const commands = useCommands();
    const clock = () => commands().conversationClock?.() ?? Date.now();
    const [now, setNow] = createSignal(clock());
    // Off screen the clock stops; shown again it reads the time once and goes on (the hidden-surface contract).
    const shown = useViewShown();
    const ticking = createMemo(() => props.data.status === 'in_progress' && !props.data.unclockedStart && shown());
    createEffect(() => {
      if (!ticking()) return;
      setNow(clock());
      const timer = setInterval(() => setNow(clock()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    const label = () => compactionStepLabel(props.data, translate, props.data.unclockedStart ? null : formatElapsed(now() - props.data.startedAt));
    const expanded = () => props.ctx.viewState.isCollapsed(conversationTextKey(props.data.id));
    const type = () => stepType(props.ctx.measureCtx?.());
    return <div class={turnProcessRow} style={{ 'padding-left': hasSummary(props.data) ? undefined : `${STEP_WORDS_X}px` }} data-slot="compaction-step" data-status={props.data.status}>
      <CollapseHeader id={conversationTextKey(props.data.id)} anchorId={props.data.id} height={type().height} wrap labelSize={type().size} labelLineHeight={type().lineHeight}
        collapsible={hasSummary(props.data)} expanded={expanded()} active={props.data.status === 'in_progress'}>{label()}</CollapseHeader>
      <ConversationTextBody data={summaryOf(props.data)} ctx={props.ctx} canExpand={hasSummary(props.data)} type={type()} padBottom={type().padBottom} />
    </div>;
  },
});
