/** @jsxImportSource solid-js */
/**
 * turn-outcome —— 一个 turn 结束后的收尾行（对照表 #12 error-state / #18 stopped-run）。
 *
 * # 被停止的一轮：一行「你已停止」，没有按钮
 * 规格（GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering §二，yangchichi 12-08 #224）：用户停止以后，这一段的末尾
 * 只画一行「你已停止」，左对齐的灰字下面一条发丝线（照 Codex 桌面版），❌ 「已停止」徽章，❌ 「继续」「丢弃」。停止时
 * 被扣下的消息不在这里：它们留在输入框上面的待发送区（`waitingMessage`），在那里发出、改、删。
 *
 * # 失败那一支不画 retry
 * Native phone interruption (#2812) is a separate recorded capability: its
 * explicit Retry creates an idempotent new attempt and retains the old ledger.
 * It does not claim that an ordinary provider supports rewind.
 *
 * 上游 `elements-error-state` 有 retry。本仓不画它，理由在下面 ①–④，是查出来的证据链：
 *
 * ① **协议层没有**（标准 ACP 至今没有，SDK 2.7.0 亦然；咕咕的 `_session/revert` 与各家扩展见下面 #3529 那段）。ACP 客户端接口的方法全集是
 *    `initialize / newSession / loadSession / prompt / cancel / setSessionConfigOption /
 *    setSessionMode / closeSession`（`session-core/src/agents/plugins/capabilities/acp.ts:52-67`）。
 *    没有 retry、没有 rewind、没有 truncate、没有 resume-turn。
 * ② **命令层没有。** `session-core/src/acp/api/contract.ts` 的 18 条命令里同样没有。
 *    阳性对照：同一把尺子在 `acp/` + `acp-agents/` + renderer `lib/acp/` 里查 `cancel`
 *    命中 73 处，查 `retry|resend|continue` 只命中循环里的 `continue` 语句 ⇒
 *    读到 0 是真阴性，不是仪器坏了。
 * ③ **能到达用户眼前的 error 就那几种。** `settleTurn` 全仓的调用点读完:live runtime 产出
 *    `done` / `cancelled` / `error`。
 *    ⚠️ 2026-09-20(#5858 / #4875)更正这一条的后半句:当年写的是「只有 `error:prompt_failed`
 *    一种,`interrupted` 那一支没有任何生产者」。前半句**是缺陷不是事实** —— 引擎死了与上游拒了
 *    共用同一个哨兵值,用户分不出;现在进程退出落 `error:process_closed`,并带着退出码/信号/
 *    stderr 尾巴。后半句当年属实,而那支死枚举已经删掉(见 `session-core` 的 `turn.ts` 抬头)。
 * ④ ⇒ 于是「重试」的唯一候选实现是把同一条 prompt 再发一次。而 `prompt_failed` 是
 *    `agent.prompt()` 整个调用抛出来的（`cell.ts:559-573`）——**它包住的是一整轮**，
 *    抛出来之前 agent 可能已经写过文件、调过工具。加上 ① 的「没有 rewind」，
 *    再发一次就是在一段**已经含着那次失败与它的副作用**的上下文后面追加第二条指令。
 *    **重发不是重试。** 不等价还接上去，就是一个会骗人的按钮 —— 比没有按钮更糟。
 * ⇒ 缺的是 turn 级的 rewind（#3529）。它后来有了，但**只在 agent 自己支持的地方**有：插件的 `acp.revert`
 * 钩子（咕咕自己的桥走 `_session/revert`，厂商走自己的 ACP 扩展）把 agent 那边的上下文截到这一轮之前；
 * 没有这个钩子的那一家，消息上就没有退回点。⇒ 失败行上，这一轮的用户消息
 * 能退回时（`canRevertMessage`），动作换成「退回重新编辑」：打开那条消息的编辑框，发送时先退回、
 * 再发改过的话 —— 那才是真的重试，因为模型已经看不到失败的那一轮。不能退回时仍是「取回指令」。
 * ①–④ 说的是不能退回的那些 agent，对它们依旧成立。
 *
 * # 那么这一行**能**真做的是什么
 *
 * 这张票说的死路是具体的：一轮出错或被停之后，**用户只能自己重打一遍指令**。
 * 那条指令还在 transcript 里 —— 缺的不是能力，只是把它拿回来的路。
 *
 * 所以这一行接的是 `onRestorePrompt`：**把这一轮的原始指令放回输入框，不发送**。
 * 它做的事与它说的话逐字相同，可当场证伪（输入框里有没有那段字）。
 * 要不要真的再跑一次由用户按发送决定 —— ④ 那个不可判定的副作用风险，
 * 交给唯一判断得了它的那个人，而不是由一个按钮替他假设。
 *
 * Failure previews and their raw details share one disclosure and one measured row.
 */
import type { MeasureCtx } from '@session-chat/core/define';
import { measureSoftWrap } from '@session-chat/core/measure/soft-wrap';
import { readableLabel, rowTranslator, wrappedRowHeight } from '../readable-label';
import { isCreditExhaustion } from '@gugu/session-core/session-record/credit-exhaustion';
import { ROW_H } from '@session-chat/components/engine/row-metrics';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { IconRestorePrompt } from '@session-chat/components/primitives/icons';
import { defineUnit } from '@session-chat/core/units';
import { turnOutcomeDetailId } from '@session-chat/state/flatten';
import type { ChatCommands } from '@session-chat/commands';
import type { TranscriptTurnOutcome, TurnOutcomeItem } from '@session-chat/model';
import { vars } from '@session-chat/styles/theme.css';
import { Show, createMemo, createSignal } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { useChatTranslator, type ChatTranslationKey, type ChatTranslator } from '@session-chat/localization';
import {
  outcomeAction,
  outcomeActionPrimary,
  outcomeBadge,
  failureBadge,
  failurePreview,
  failureRule,
  FAILURE_INSET,
  FAILURE_SEPARATOR,
  DETAIL_LINE_H,
  DETAIL_PAD_Y,
  DETAIL_PAD_X,
  outcomeDetail as outcomeDetailBand,
  outcomeShell,
  outcomeBadgeLabel,
  outcomeBadgeSeparator,
  OUTCOME_BADGE_GAP_PX,
  outcomeReason,
  outcomeRow,
  outcomeRuleTrail,
  outcomeStoppedLine,
  STOPPED_LINE_H,
} from './turn-outcome.css';

type OutcomeOf<K extends TranscriptTurnOutcome['kind']> = Extract<TranscriptTurnOutcome, { kind: K }>;
type ErrorReason = NonNullable<OutcomeOf<'error'>['reason']>;

/**
 * 内部枚举 → 人话文案键。**类型上穷尽**：少一个键编译不过，
 * 所以 ACP 新增枚举值时这里会红，而不是把标识符漏给用户。
 */
const ERROR_REASON_KEY: Record<ErrorReason, ChatTranslationKey> = {
  send_failed: 'transcript.reasonSendFailed',
  prompt_failed: 'transcript.reasonPromptFailed',
  empty_reply: 'transcript.reasonEmptyReply',
  process_closed: 'transcript.reasonProcessClosed',
  spawn_failed: 'transcript.reasonSpawnFailed',
  initialize_failed: 'transcript.reasonInitializeFailed',
  new_session_failed: 'transcript.reasonNewSessionFailed',
  load_session_failed: 'transcript.reasonLoadSessionFailed',
  cancel_failed: 'transcript.reasonCancelFailed',
  set_config_failed: 'transcript.reasonSetConfigFailed',
  set_mode_failed: 'transcript.reasonSetModeFailed',
};

/** 原因的人话说明；没有 reason 时返回 null（文案自己已经说清了发生什么）。 */
function reasonText(outcome: TranscriptTurnOutcome, translate: ChatTranslator): string | null {
  switch (outcome.kind) {
    case 'error':
      if (outcome.phoneInterruption) return null;
      if (outcome.replyCut) return translate('transcript.reasonReplyCut');
      // The failing side's own words, never reworded: what the provider said (#7103), else the error as it came. Only a
      // failure that came with no words says which step failed. 「重新登录」 is the condition row at the end of the list.
      return outcome.said || outcome.detail?.trim() || (outcome.reason ? translate(ERROR_REASON_KEY[outcome.reason]) : null);
    default:
      return null;
  }
}

function outcomeLabel(outcome: TranscriptTurnOutcome, translate: ChatTranslator): string {
  switch (outcome.kind) {
    case 'error':
      if (outcome.phoneInterruption) return translate('transcript.interrupted');
      return translate('transcript.turnFailed', { reason: '' });
    case 'done':
      return outcome.reason === 'refusal' ? translate('transcript.turnRefused') : translate('transcript.turnCompleted', { reason: '' });
    default:
      return translate('transcript.turnFinished', { reason: '' });
  }
}

function outcomeDetail(outcome: TranscriptTurnOutcome): string | null {
  if (outcome.kind !== 'error') return null;
  const detail = outcome.detail?.trim();
  return detail || null;
}

/** Raw details scroll after six visual lines, including soft wraps. */
function detailBandHeight(text: string, width: number, ctx: MeasureCtx): number {
  let lines = 0;
  for (const line of text.split('\n')) {
    lines += measureSoftWrap(line, Math.max(1, width - 2 * DETAIL_PAD_X), ctx.theme.fonts.code.font).visualLineCount;
    if (lines >= 6) break;
  }
  return Math.min(6, lines) * DETAIL_LINE_H + 2 * DETAIL_PAD_Y;
}

// A stop reason already says which turn and who stopped it. Adding “turn cancelled” made the badge
// say the same thing twice. Send failures name the whole outcome too; other errors retain a label.
function badgeParts(
  outcome: TranscriptTurnOutcome,
  translate: ChatTranslator
): { label: string; reason: string | null } {
  const reason = reasonText(outcome, translate);
  if (outcome.kind === 'error' && outcome.reason === 'send_failed' && reason) return { label: reason, reason: null };
  return { label: outcomeLabel(outcome, translate), reason };
}

/** A failed or refused turn: the ones that leave a person stuck, and the only ones this row offers to step back from. */
function isStuckOutcome(outcome: TranscriptTurnOutcome): boolean {
  return outcome.kind === 'error' || (outcome.kind === 'done' && outcome.reason === 'refusal');
}

/** The failed turn's own message, when the agent can step back to before it. Shared by DOM and measurement. */
function rewindItemId(data: TurnOutcomeItem, commands: ChatCommands | undefined): string | null {
  const itemId = data.promptItemId;
  return isStuckOutcome(data.outcome) && itemId && commands?.onEditMessage && commands.canRevertMessage?.(itemId) ? itemId : null;
}

/** Do not duplicate an unsent input. A missing key can be fixed while its prompt is restored. */
function hasRestorablePrompt(data: TurnOutcomeItem, hasRefusalAction: boolean): boolean {
  return (!hasRefusalAction || (data.outcome.kind === 'error' && data.outcome.guguReason === 'key-missing'))
    && Boolean(data.prompt) && data.outcome.kind !== 'cancelled'
    && !(data.outcome.kind === 'error' && data.outcome.phoneInterruption)
    && !(data.outcome.kind === 'error' && data.outcome.reason === 'send_failed');
}

/** Gugu credits ran out: the gateway's refusal is the row's text; the way on is topping up. */
function topUp(outcome: TranscriptTurnOutcome, commands: ChatCommands | undefined) {
  return isCreditExhaustion(outcome) ? commands?.onRechargeCredits ?? null : null;
}

function phoneRetry(outcome: TranscriptTurnOutcome, commands: ChatCommands | undefined) {
  if (outcome.kind !== 'error' || !commands) return null;
  const target = outcome.phoneInterruption, go = commands.onRetryPhoneSession;
  return target?.retryable && go && commands.canRetryPhoneSession?.(target.jobId) !== false ? { jobId: target.jobId, go } : null;
}

function measureOutcomeActions(data: TurnOutcomeItem, ctx: MeasureCtx, t: ChatTranslator, refusalLabel?: string) {
  const { outcome } = data, { commands } = ctx;
  const actions: number[] = [];
  const actionWidth = (text: string, icon = false) => readableLabel(text, ctx, ctx.width, 14, 20, 500).width + 20 + (icon ? 18 : 0);
  if (refusalLabel !== undefined) actions.push(actionWidth(refusalLabel));
  if (outcome.kind === 'error' && outcome.helpLink) actions.push(actionWidth(outcome.helpLink.label));
  if (topUp(outcome, commands)) actions.push(actionWidth(t('transcript.rechargeCredits')));
  if (phoneRetry(outcome, commands)) actions.push(actionWidth(t('transcript.retryPhoneTask')));
  if (rewindItemId(data, commands)) actions.push(actionWidth(t('transcript.rewindTurn')));
  else if (hasRestorablePrompt(data, refusalLabel !== undefined) && commands?.onRestorePrompt) actions.push(actionWidth(t('transcript.restorePrompt'), true));
  if (outcome.kind === 'error' && commands?.onReportTurn) actions.push(actionWidth(t('transcript.reportTurn')));
  return actions;
}


function layoutCompactOutcome(ctx: MeasureCtx, labelText: string, reason: string | null, actions: readonly number[]) {
  const label = readableLabel(labelText, ctx, ctx.width - 20, 12, 18);
  const separator = reason ? 2 * OUTCOME_BADGE_GAP_PX : 0;
  const natural = label.width + (reason ? readableLabel(reason, ctx).width + separator : 0) + 20;
  const badgeWidth = Math.min(ctx.width, natural);
  const description = reason ? readableLabel(reason, ctx, badgeWidth - 20 - label.width - separator) : null;
  const badgeHeight = Math.max(24, label.height + 6, (description?.height ?? 0) + 6);
  const rule = [{ width: 8, height: 1 }];
  const wrapped = badgeWidth + actions.reduce((sum, value) => sum + value + 8, 0) + (rule.length ? 16 : 0) > ctx.width;
  const height = wrappedRowHeight([{ width: badgeWidth, height: badgeHeight }, ...rule, ...actions.map(width => ({ width, height: 28 }))], ctx.width, 8, 4);
  return { label: label.text, reason: description?.text, detail: null, badgeWidth, badgeHeight, wrapped, height: Math.max(32, height + 4) };
}

/** Gugu's words for a refusal only when the turn brought none of its own: a provider refusing a typed key says so itself. */
function refusalWords(outcome: TranscriptTurnOutcome, refused: { text: string } | null | undefined): string | null {
  return outcome.kind === 'error' && (outcome.said || outcome.detail?.trim()) ? null : refused?.text ?? null;
}

function outcomeLaneLayout(data: TurnOutcomeItem, ctx: MeasureCtx) {
  const t = rowTranslator(ctx), outcome = data.outcome, commands = ctx.commands;
  const refused = outcome.kind === 'error' && outcome.guguReason ? commands?.describeRefusal?.(outcome.guguReason, outcome.guguDetail) : null;
  const { label, reason: defaultReason } = badgeParts(outcome, t);
  const reason = refusalWords(outcome, refused) ?? defaultReason;
  const actions = measureOutcomeActions(data, ctx, t, refused?.action?.label);
  if (!isStuckOutcome(outcome)) return layoutCompactOutcome(ctx, label, reason, actions);
  const available = Math.max(1, ctx.width - FAILURE_INSET);
  const actionSpace = actions.reduce((sum, width) => sum + Math.ceil(width) + 8, 0);
  const preview = reason ? label + FAILURE_SEPARATOR + reason : label;
  const inlineWidth = Math.max(1, available - actionSpace);
  const inline = actionSpace > 0 && inlineWidth >= readableLabel(label, ctx, available, 14, 20).width
    ? readableLabel(preview, ctx, inlineWidth, 14, 20) : null;
  // Give the message the full line before clamping it. Actions can follow on the next line.
  const wrapActions = actionSpace > 0 && (!inline || inline.height > 40);
  const badgeWidth = wrapActions ? available : inlineWidth;
  const measured = inline && !wrapActions ? inline : readableLabel(preview, ctx, badgeWidth, 14, 20);
  const detail = outcomeDetail(outcome) ?? (measured.height > 40 ? reason ?? label : null);
  const badgeHeight = detail && ctx.expanded(turnOutcomeDetailId(data.turnId))
    ? detailBandHeight(detail, badgeWidth, ctx)
    : Math.min(40, measured.height);
  const height = wrappedRowHeight([{ width: badgeWidth, height: badgeHeight }, ...actions.map(width => ({ width: Math.ceil(width), height: 28 }))], available, 8, 4);
  return { label, reason, badgeWidth, badgeHeight, wrapped: wrapActions, height: Math.max(ROW_H, height + 4), detail };
}

export const turnOutcomeUnitDef = defineUnit<TurnOutcomeItem, { rowH: number }>({
  kind: 'turn-outcome',
  // The outer margin leaves room for the preceding text without increasing row height.
  // Upstream uses a 12 px gap. Keep that breathing room in the outer margin instead of changing the row's measured height.
  margin: { top: 8, bottom: 4 },
  vars: { rowH: ROW_H },

  measure(data, ctx) {
    if (data.outcome.kind === 'cancelled') return STOPPED_LINE_H;
    return outcomeLaneLayout(data, ctx).height;
  },

  Render(props) {
    const translate = useChatTranslator();
    const lane = createMemo(() => outcomeLaneLayout(props.data, props.ctx.measureCtx!()));
    const commands = useCommands();
    const isError = () => isStuckOutcome(props.data.outcome);
    // #7103 咕咕拒了这一轮的票:原因那一截与那颗按钮都由宿主按原因表给。
    const refusal = () => {
      const outcome = props.data.outcome;
      const describe = commands().describeRefusal;
      return outcome.kind === 'error' && outcome.guguReason && describe ? describe(outcome.guguReason, outcome.guguDetail) : null;
    };
    const parts = () => badgeParts(props.data.outcome, translate);
    const detail = () => lane().detail;
    const [retryingJob, setRetryingJob] = createSignal<string | null>(null);
    const retryablePhone = () => phoneRetry(props.data.outcome, commands());
    const helpLink = () => props.data.outcome.kind === 'error' ? props.data.outcome.helpLink : undefined;

    /**
     * 两个门都得开：宿主接了回调 **且** 这一轮真有一条可还的用户指令。
     * 缺任何一个都不渲染 —— 本仓铁律「控件要么真生效，要么不渲染」在这里是结构约束，
     * 不是靠人记得别渲染。
     */

    const rewindable = () => rewindItemId(props.data, commands());

    const restorable = () => {
      if (rewindable()) return null;
      // ⚠️ 被停止那一支**不出这颗**。上游 stopped-run 的 lane 上只有 Continue 与 Discard，
      // 而「取回指令」是本仓给 error-state 那一族做的东西 —— 把它塞进 stopped-run 的位置，
      // 就是拿自家控件顶掉上游的设计。owner 连下四次「严格遵循人家的设计」，指的正是这里。
      if (!hasRestorablePrompt(props.data, Boolean(refusal()?.action))) return null;
      const text = props.data.prompt;
      if (!text) return null;
      const restore = commands().onRestorePrompt;
      if (!restore) return null;
      return { text, restore };
    };

    const detailId = () => turnOutcomeDetailId(props.data.turnId);
    // 反转语义:存下来的 "collapsed" 就是「展开了」—— 与 `ctx.expanded(id)` 同一个开关。
    const detailOpen = () => Boolean(detail()) && props.ctx.viewState.isCollapsed(detailId());
    // The person stopped this turn: one line, 「你已停止」 (spec §二 #224; see the head of this file).
    const stoppedLine = () => (
      <div data-slot="turn-outcome" data-outcome="cancelled" class={outcomeShell} style={{ height: `${STOPPED_LINE_H}px` }}>
        <div data-slot="turn-outcome-stopped" role="status" class={outcomeStoppedLine}>{translate('transcript.youStopped')}</div>
      </div>
    );
    return props.data.outcome.kind === 'cancelled' ? stoppedLine() : (
      <div
        data-slot="turn-outcome"
        data-outcome={props.data.outcome.kind}
        data-detail-open={detailOpen() ? 'true' : undefined}
        class={outcomeShell}
        style={{ height: `${lane().height}px` }}
      >
        <div
          data-slot="turn-outcome-lane"
          // error 用 alert（打断读屏，因为它要求用户注意）；其余用 status（礼貌播报）。
          role={isError() ? 'alert' : 'status'}
          class={outcomeRow}
          style={{
            height: `${lane().height}px`,
            position: 'relative',
            'padding-left': isError() ? FAILURE_INSET + 'px' : undefined,
            'flex-wrap': 'wrap', 'row-gap': '4px',
            color: isError() ? vars.fgError : vars.fgMuted,
          }}
        >
          {/* 徽章。行里的一切读的都是 accessor
              （`parts()` / `isError()`），❌ 不在 Show 回调外把它们捕获成常量 —— 行组件按下标
              复用，捕获过的值换单元时不会重算（对照钉在 turn-process-fold.contract.test.tsx）。 */}
          <Dynamic
            style={{ width: `${lane().badgeWidth}px`, height: `${lane().badgeHeight}px` }}
            component={detail() ? 'button' : 'span'}
            type={detail() ? 'button' : undefined}
            data-slot="turn-outcome-badge"
            data-detail-toggle={detail() ? 'true' : undefined}
            data-collapse-id={detail() ? detailId() : undefined}
            // 开关的 id 带命名空间后缀,`unitIndexOf` 查不到 ⇒ 这里报出自己所在的那一行,
            // 让滚动锚点钉得住(否则点开视口上方那一行时,transcript 会在读者眼皮底下跳)。
            data-collapse-anchor={detail() ? props.data.id : undefined}
            aria-expanded={detail() ? (detailOpen() ? 'true' : 'false') : undefined}
            class={isError() ? failureBadge : outcomeBadge}
            // aria-label 会**整条顶掉**可见文案的无障碍名 ⇒ 两截话都得带上，否则读屏用户听到的是
            // 「回合失败: <原文>」,丢了「这一轮怎么了」那半句。❌ 别写成 `{...(detail() ? {…} : {})}`:
            // spread 里的 `detail()` 只在创建那一刻求值一次,而行组件按下标复用 ⇒ 换单元时不重算。
            aria-label={
              detail()
                ? `${[parts().label, refusalWords(props.data.outcome, refusal()) ?? parts().reason].filter(Boolean).join(translate('metadata.separator'))}: ${detail()}`
                : undefined
            }
            title={detail() ?? undefined}
          >
            <Show when={detailOpen()} fallback={
              <span class={isError() ? failurePreview : undefined} style={{ display: isError() ? undefined : 'contents' }}>
                <span data-slot="turn-outcome-label" class={isError() ? undefined : outcomeBadgeLabel}>{lane().label}</span>
                <Show when={lane().reason}>{reason => <>
                  <Show when={isError()} fallback={<span aria-hidden="true" class={outcomeBadgeSeparator} />}>{FAILURE_SEPARATOR}</Show>
                  <span data-slot="turn-outcome-reason" class={isError() ? undefined : outcomeReason} style={{ color: vars.fgMuted }}>
                    {reason()}
                  </span>
                </>}</Show>
              </span>
            }>
              <pre data-slot="turn-outcome-detail" class={outcomeDetailBand} style={{ height: lane().badgeHeight + 'px' }}>{detail()}</pre>
            </Show>
          </Dynamic>
          <span data-slot="turn-outcome-rule" data-rule={isError() ? 'leading' : 'trail'} aria-hidden="true"
            class={isError() ? failureRule : outcomeRuleTrail} />
          <Show when={refusal()?.action}>
            {(action) => (
              <button
                type="button"
                data-slot="turn-outcome-refusal-action"
                class={outcomeActionPrimary}
                onClick={() => action().run()}
              >
                {action().label}
              </button>
            )}
          </Show>
          <Show when={helpLink()}>
            {(link) => <a data-slot="turn-outcome-help" class={outcomeActionPrimary} style={{ 'text-decoration': 'none' }}
              href={link().url} target="_blank" rel="noreferrer">{link().label}</a>}
          </Show>
          <Show when={topUp(props.data.outcome, commands())}>
            {(recharge) => <button type="button" data-slot="credit-recharge" class={outcomeActionPrimary}
              onClick={() => recharge()()}>{translate('transcript.rechargeCredits')}</button>}
          </Show>
          <Show when={retryablePhone()}>
            {(target) => <button type="button" data-slot="turn-outcome-phone-retry" class={outcomeActionPrimary}
              disabled={retryingJob() === target().jobId}
              onClick={async () => {
                const action = target();
                if (retryingJob() === action.jobId) return;
                setRetryingJob(action.jobId);
                try { await action.go({ itemId: props.data.id, jobId: action.jobId }); }
                finally { setRetryingJob(null); }
              }}>{translate('transcript.retryPhoneTask')}</button>}
          </Show>
          <Show when={rewindable()}>
            {(itemId) => (
              <button
                type="button"
                data-slot="turn-outcome-rewind"
                class={outcomeActionPrimary}
                aria-label={translate('transcript.rewindTurnHint')}
                title={translate('transcript.rewindTurnHint')}
                onClick={() => commands().onEditMessage?.({ itemId: itemId() })}
              >
                {translate('transcript.rewindTurn')}
              </button>
            )}
          </Show>
          <Show when={restorable()}>
            {(target) => (
              <button
                type="button"
                data-slot="turn-outcome-action"
                class={outcomeAction}
                // 可见文案只说「取回指令」；完整承诺（**不会自动重发**）写在无障碍名字里，
                // 免得一个 12px 的胶囊替产品许下它兑现不了的话。
                aria-label={translate('transcript.restorePromptHint')}
                title={translate('transcript.restorePromptHint')}
                onClick={() =>
                  target().restore({
                    itemId: props.data.id,
                    text: target().text,
                    source: 'turn-outcome',
                  })
                }
              >
                <IconRestorePrompt />
                {translate('transcript.restorePrompt')}
              </button>
            )}
          </Show>
          {/* 只在明确报错的那一轮(❌ 被停止、正常结束、拒答):把这一轮的 id 交给宿主的问题反馈。 */}
          <Show when={props.data.outcome.kind === 'error' && commands().onReportTurn}>
            {(report) => (
              <button
                type="button"
                data-slot="turn-outcome-report"
                class={outcomeAction}
                onClick={() => report()({
                  turnId: props.data.turnId,
                  startedAt: props.data.startedAt,
                  endedAt: props.data.endedAt,
                  summary: [parts().label, refusalWords(props.data.outcome, refusal()) ?? parts().reason].filter(Boolean).join(translate('metadata.separator')),
                })}
              >
                {translate('transcript.reportTurn')}
              </button>
            )}
          </Show>
        </div>
      </div>
    );
  },
});
