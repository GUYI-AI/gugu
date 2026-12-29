/** @jsxImportSource solid-js */
/**
 * session-condition —— 这条会话**此刻**的状态，贴在消息列表最后一行
 * （spec `session-always-openable`）。
 *
 * # 它替换掉了什么
 *
 * 此前这些状态各自占一张**整屏不透明错误页**（`acp-chat-panel.tsx` 里那个 `inset-0` 覆盖层，
 * 7 种分支）。那张页把已经画好的聊天记录整块盖住 —— 用户连自己昨天说过什么都看不到。
 * owner 2026-09-19 的裁决：
 *
 * > 任何 bug 都不应该让会话打不开才对吧,也不应该有任何需要横幅性质的 ui 表达,
 * > 有问题就像消息一样贴消息列表才对吧.
 *
 * # 为什么不是转录条目
 *
 * 寿命不同，见 `SessionConditionItem` 抬头：条件消失这一行就该消失。
 * ❌ 别为了「留个痕」把它写进历史 —— 那会让装好引擎之后，对话里永远挂着一句「没装」。
 * 真正该留痕的那些事（模型没了、上下文被重开）走 `session-notice` / `context-reset`。
 *
 * # 动作是句子里的一段字
 *
 * ❌ 不在行底下单独摆一颗按钮 —— owner 对那种形态的原话是「你这样搞得很突兀」。
 * 没有可做的事就只说事实（例如引擎正在更新：等几秒它自己就好了）。
 */
import { For, Show } from 'solid-js';
import type { MeasureCtx } from '@session-chat/core/define';
import { readableLabel, rowTranslator } from '../readable-label';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import type { SessionConditionItem } from '@session-chat/model';
import { boundaryAction, boundaryLabel, boundaryRaw, boundaryRow, boundaryRule } from './boundary.css';

/** 行高（px）。与 `compaction` / `context-reset` / 日界行同一个解剖。 */
const SESSION_CONDITION_ROW_H = 24;

const LABEL_KEY: Record<SessionConditionItem['code'], string> = {
  'harness-missing': 'transcript.condition.harnessMissing',
  'harness-updating': 'transcript.condition.harnessUpdating',
  'auth-required': 'transcript.condition.authRequired',
  'provider-session-missing': 'transcript.condition.providerSessionMissing',
  'adapter-lost': 'transcript.condition.adapterLost',
  'start-failed': 'transcript.condition.startFailed',
  'history-unavailable': 'transcript.condition.historyFailed',
  'machine-unreachable': 'transcript.condition.machineUnreachable',
  'machine-attention': 'transcript.condition.machineAttention',
  'membership-required': 'transcript.condition.membershipRequired',
  'turn-interrupted': 'transcript.condition.turnInterruptedUnclean',
  'group-join-failed': 'transcript.condition.groupJoinFailed',
};

function conditionLabel(data: SessionConditionItem, translate: import('@session-chat/localization').ChatTranslator): string { return data.label ??
      translate(
        data.code === 'provider-session-missing' && data.hasVisibleHistory
          ? 'transcript.condition.providerSessionMissingWithHistory'
          : LABEL_KEY[data.code],
        data.labelValues
      );
}

/** The conversation's fold switch for 详情: by the raised text too, so another failure starts closed. */
const rawKey = (data: SessionConditionItem) => `${data.id}:${data.raw}`;
/** The opened text's padding, both sides of each axis, and its gap from the row. */
const RAW_PAD = 8;
const RAW_GAP = 6;

function boundaryLayout(data: SessionConditionItem, ctx: MeasureCtx) {
  const translate = rowTranslator(ctx);
  const words = [...(data.actions ?? []).map(action => action.label), ...(data.raw ? [translate('transcript.condition.details')] : [])];
  const actions = words.reduce((sum, word) => sum + readableLabel(word, ctx).width + 10, 0);
  return readableLabel(conditionLabel(data, translate), ctx, ctx.width - 20 - actions, 12, 18);
}

const rowHeight = (data: SessionConditionItem, ctx: MeasureCtx) => Math.max(SESSION_CONDITION_ROW_H, boundaryLayout(data, ctx).height + 6);
const rawLayout = (data: SessionConditionItem, ctx: MeasureCtx) =>
  data.raw && ctx.expanded(rawKey(data)) ? readableLabel(data.raw, ctx, ctx.width - 2 * RAW_PAD, 12, 18) : null;

export const sessionConditionUnitDef = defineUnit<SessionConditionItem, { rowH: number }>({
  kind: 'session-condition',
  margin: { top: 16, bottom: 12 },
  vars: { rowH: SESSION_CONDITION_ROW_H },

  measure(data, ctx) {
    const raw = rawLayout(data, ctx);
    return rowHeight(data, ctx) + (raw ? raw.height + 2 * RAW_PAD + RAW_GAP : 0);
  },

  Render(props) {
    const translate = useChatTranslator();
    const commands = useCommands();
    const layout = () => boundaryLayout(props.data, props.ctx.measureCtx!());
    const label = () => conditionLabel(props.data, translate);

    const raw = () => rawLayout(props.data, props.ctx.measureCtx!());

    return (
      <div>
        <div
          data-slot="session-condition"
          data-condition-code={props.data.code}
          role="status"
          aria-label={label()}
          class={boundaryRow}
          // Keep the readable condition and its actions; diagnostics stay behind 详情 and in the host log.
          title={label()}
          style={{ height: `${rowHeight(props.data, props.ctx.measureCtx!())}px` }}
        >
          <span data-slot="session-condition-rule" aria-hidden="true" class={boundaryRule} />
          <span data-slot="session-condition-label" class={boundaryLabel}>
            {layout().text}
          </span>
          <For each={props.data.actions ?? []}>
            {(action, index) => (
              <button
                type="button"
                data-slot="session-condition-action"
                class={boundaryAction}
                disabled={action.pending}
                onClick={event => commands().onConditionAction?.({ index: index(), anchor: event.currentTarget })}
              >
                {action.label}
              </button>
            )}
          </For>
          <Show when={props.data.raw}>
            <button
              type="button"
              data-slot="session-condition-details"
              class={boundaryAction}
              aria-expanded={props.ctx.viewState.isCollapsed(rawKey(props.data))}
              data-collapse-id={rawKey(props.data)}
              data-collapse-anchor={props.data.id}
            >
              {translate('transcript.condition.details')}
            </button>
          </Show>
          <span data-slot="session-condition-rule" aria-hidden="true" class={boundaryRule} />
        </div>
        <Show when={raw()}>
          {/* ❌ `<pre>`: its monospace default is wider than the font the breaks were measured in. */}
          {(shown) => <div data-slot="session-condition-raw" class={boundaryRaw} style={{ 'margin-top': `${RAW_GAP}px`, padding: `${RAW_PAD}px` }}>{shown().text}</div>}
        </Show>
      </div>
    );
  },
});
