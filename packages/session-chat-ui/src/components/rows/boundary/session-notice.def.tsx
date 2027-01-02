/** @jsxImportSource solid-js */
/**
 * session-notice —— 这条会话的运行条件出了事，而会话照常在跑（spec `session-always-openable`）。
 *
 * # 为什么是一行
 *
 * owner 2026-09-19 的裁决：「任何 bug 都不应该让会话打不开才对吧,也不应该有任何需要横幅性质的
 * ui 表达,有问题就像消息一样贴消息列表才对吧」。故障和「模型回了一段话」「上下文被压缩了」
 * 是同一类东西 —— 这条对话里发生的一件事，所以它的位置就是列表里的一行。
 *
 * ⚠️ 与 `compaction` / `context-reset` 共用 `boundary.css.ts` 的视觉，但说的不是一件事：
 * 那两条讲的是 **agent 手里的上下文**变了（只剩摘要 / 什么都没有），
 * 这一条讲的是**上下文没问题、跑它的条件变了**。❌ 别合并。
 *
 * # 为什么细节不画在行上
 *
 * 同 `context-reset`：provider 那句原文是给排查用的，落在条目里（`detail`）与悬停提示里。
 * 行上只说用户此刻要做的那个判断 —— 我选的模型没跑，现在跑的是哪个。
 */
import type { MeasureCtx } from '@session-chat/core/define';
import { readableLabel, rowTranslator } from '../readable-label';
import { defineUnit } from '@session-chat/core/units';
import { Show } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import type { ChatCommands } from '@session-chat/commands';
import type { TranscriptSessionNotice } from '@gugu/session-core/acp';
import { effortName } from '@gugu/session-core/models/effort-labels';
import { boundaryAction, boundaryLabel, boundaryLabelShrinkable, boundaryRow, boundaryRule } from './boundary.css';

/** 行高（px）。与 `compaction` / `context-reset` / 日界行同一个解剖。 */
const SESSION_NOTICE_ROW_H = 24;

/** Only what was looked for and where (owner 12-17): no file, the file without the item, or fewer words than drawn. */
function missingLabel(data: TranscriptSessionNotice, translate: import('@session-chat/localization').ChatTranslator): string {
  const path = data.requestedValue ?? '';
  const key = data.effectiveValue;
  if (key === undefined) return translate('transcript.sessionNotice.transcriptFileMissing', { path });
  if (!data.title) return translate('transcript.sessionNotice.transcriptEntryMissing', { path, key });
  const [had = '', drawn = ''] = data.title.split('/');
  return translate('transcript.sessionNotice.transcriptEntryShort', { path, key, had, drawn });
}

function noticeLabel(data: TranscriptSessionNotice, translate: import('@session-chat/localization').ChatTranslator): string {
      // 供应商提示:它说什么行上就写什么(title 原文),description 在悬停提示里。
      if (data.code === 'provider-notice') return data.title ?? data.detail;
      const running = data.effectiveValue;
      // 退回:被删掉的几轮 agent 看不到、也切不回去,这里只记一个数。
      if (data.code === 'history-reverted') return translate('transcript.sessionNotice.historyReverted', { count: running ?? '' });
      // 宿主恒带被跳过的技能名(session-materialization skillUnmountedNotice);原因在悬停的 detail 里。
      if (data.code === 'skill-unmounted') return translate('transcript.sessionNotice.skillUnmounted', { skills: running ?? '' });
      if (data.code === 'transcript-entry-missing') return missingLabel(data, translate);
      // 推理档那一条只在 provider 确认了现在的档之后才会发出(runtime applyInitialEffort),恒带 running。
      if (data.code === 'effort-unavailable') {
        return translate('transcript.sessionNotice.effortUnavailable', { running: running ? effortName(running, translate) : '' });
      }
      if (data.code === 'form-declined') return translate('transcript.sessionNotice.formDeclined');
      if (data.code === 'full-access-unavailable') return translate('transcript.sessionNotice.fullAccessUnavailable');
      if (data.code === 'auto-review-unavailable') return translate('transcript.sessionNotice.autoReviewUnavailable');
      if (data.code === 'model-leaks-tool-markers') {
        return translate('transcript.sessionNotice.modelLeaksToolMarkers', { running: running ?? '' });
      }
      // ⚠️ provider 不报 model 维度时（#5047 那个 codex 桥**正是**这种）我们说不出「现在跑的是什么」。
      //    那时 ❌ 不许把空串插进句子 —— 行上会写成「现在跑的是 」，断在那里。
      if (running === undefined) {
        return translate(
          data.code === 'model-unavailable'
            ? 'transcript.sessionNotice.modelUnavailableDefault'
            : 'transcript.sessionNotice.modelSubstitutedUnknown'
        );
      }
      return data.code === 'model-unavailable'
        ? translate('transcript.sessionNotice.modelUnavailable', { running })
        : translate('transcript.sessionNotice.modelSubstituted', { running });
    }

/**
 * The hover text: what it means in the reader's language, then the raw detail. The sentence for an untaken level is
 * this renderer's own key, fed by `requestedValue`: a row from a newer host never asks an older reader for a key it lacks.
 */
function noticeTitle(data: TranscriptSessionNotice, translate: import('@session-chat/localization').ChatTranslator): string {
  if (data.code === 'effort-unavailable' && data.requestedValue) {
    return `${translate('transcript.sessionNotice.effortNotOffered', { effort: effortName(data.requestedValue, translate) })}\n${data.detail}`;
  }
  return data.explanation
    ? `${translate(data.explanation.key, data.explanation.params ?? {})}\n${data.detail}`
    : data.detail;
}

/** The one action a notice row offers, when the host wired it (only the Auto-unavailable row has one). */
function noticeAction(data: TranscriptSessionNotice, commands: ChatCommands | undefined): (() => void) | null {
  return data.code === 'auto-review-unavailable' && commands?.onChangePermission ? commands.onChangePermission : null;
}

function boundaryLayout(data: TranscriptSessionNotice, ctx: MeasureCtx) {
  const actions = noticeAction(data, ctx.commands)
    ? readableLabel(rowTranslator(ctx)('transcript.sessionNotice.changePermission'), ctx).width + 10
    : 0;
  return readableLabel(noticeLabel(data, rowTranslator(ctx)), ctx, ctx.width - 20 - actions, 12, 18);
}

export const sessionNoticeUnitDef = defineUnit<TranscriptSessionNotice, { rowH: number }>({
  kind: 'session-notice',
  margin: { top: 16, bottom: 12 },
  vars: { rowH: SESSION_NOTICE_ROW_H },

  measure(data, ctx, vars_) { return Math.max(vars_.rowH, boundaryLayout(data, ctx).height + 6); },

  Render(props) {
    const translate = useChatTranslator();
    const commands = useCommands();
    const action = () => noticeAction(props.data, commands());
    const layout = () => boundaryLayout(props.data, props.ctx.measureCtx!());
    const label = () => noticeLabel(props.data, translate);

    return (
      <div
        data-slot="session-notice"
        data-notice-code={props.data.code}
        role="separator"
        aria-label={label()}
        class={boundaryRow}
        // 排查要的是 provider 那句原文,给鼠标停留看得到,而不摊在正文里。harness 说了这是什么意思(explainError)时,
        // 那句话(按界面语言)排在原文前面 —— 那是用户自己能修好的线索。
        title={noticeTitle(props.data, rowTranslator(props.ctx.measureCtx!()))}
        style={{ height: `${Math.max(props.vars.rowH, layout().height + 6)}px` }}
      >
        <span data-slot="session-notice-rule" aria-hidden="true" class={boundaryRule} />
        <span data-slot="session-notice-label" class={`${boundaryLabel} ${boundaryLabelShrinkable}`} style={{ 'flex-shrink': 0, width: `${Math.min(layout().width, props.ctx.measureCtx!().width - 20)}px` }}>
          {layout().text}
        </span>
        <Show when={action()}>
          {(run) => (
            <button type="button" data-slot="session-notice-action" class={boundaryAction} onClick={() => run()()}>
              {translate('transcript.sessionNotice.changePermission')}
            </button>
          )}
        </Show>
        <span data-slot="session-notice-rule" aria-hidden="true" class={boundaryRule} />
      </div>
    );
  },
});
