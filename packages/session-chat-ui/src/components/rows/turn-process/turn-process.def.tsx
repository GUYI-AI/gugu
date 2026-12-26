/** @jsxImportSource solid-js */
/**
 * turn-process — 一轮工作的时间头(#4874 → #4981)。
 *
 * 投递时显示收件人和已知的启动阶段。开轮后即使还没有可折叠的内容也开始计时。
 * 折叠头和对话布局共用同一份计时和结束原因。
 *
 * 同屏只让一处在动:底下有内容(`withBody`)时头只数秒、不带微光 —— 底下活着的那些行自己带着;头再一起扫,
 * 两三处同时亮暗就是「不断闪烁」(owner 2026-10-22)。数秒时数字等宽(见 `turnProcessHeaderSlot`),头上的字与箭头不挪窝。
 *
 * Use the recorded runtime clock so remounting a virtual row does not restart the timer.
 */
import type { MeasureCtx } from '@session-chat/core/define';
import { readableLabel, rowTranslator } from '../readable-label';
import { HEADER_ROW_EXTRA_H } from '@session-chat/components/engine/row-metrics';
import { useTheme } from '@session-chat/components/contexts/ThemeContext';
import { CollapseHeader } from '@session-chat/components/primitives/CollapseHeader';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator } from '@session-chat/localization';
import type { TurnProcessItem } from '@session-chat/model';
import { tickingHead, turnProcessExpanded, turnProcessLabel } from '@session-chat/state/turn-fold';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { conversationHeader, conversationHeadBreak, conversationName, conversationProcessLine, conversationTime } from '../message/conversation-message.css';
import { UserMessageActions } from '../message/UserMessageActions';
import { CONVERSATION_FOOTER_H } from '../message/conversation-body';
import { processButtonLayout } from '../message/process-row-layout';
import { ConversationProcess } from '../message/ConversationProcess';
import { ProcessBackgroundList, ProcessBackgroundPill, backgroundHeight } from '../message/ConversationMessage';
import { conversationHeaderLayout } from '../message/conversation-header-layout';
import { SenderName } from '../message/SenderName';
import { conversationAgentTarget } from '@session-chat/lib/sender-target';
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { turnProcessHeaderSlot, turnProcessLine, turnProcessRow, silentLine } from './turn-process.css';

function headerLayout(data: TurnProcessItem, ctx: MeasureCtx) {
  return conversationHeaderLayout({ kind: 'message', role: 'assistant', text: '', id: data.id,
    conversationProcess: data, conversationPreviousSpeaker: data.conversationPreviousSpeaker }, ctx, ctx.commands?.conversationAgentName?.() ?? 'Agent');
}
function silentLayout(ctx: MeasureCtx) { return readableLabel(rowTranslator(ctx)('transcript.processSilent'), ctx, ctx.width, 12, 22); }
function classicHeight(data: TurnProcessItem, ctx: MeasureCtx) {
  const sampleClock = (data.startedAt ?? 0) + 999 * 3600000 + 59 * 60000;
  const label = readableLabel(turnProcessLabel(data, sampleClock, rowTranslator(ctx), ctx.commands?.conversationAgentName?.()), ctx, ctx.width - 20, ctx.theme.config.roles.body.size, 18);
  return Math.max(ctx.theme.fonts.body.lineHeight + HEADER_ROW_EXTRA_H, label.height + 8);
}
function conversationHeight(data: TurnProcessItem, ctx: MeasureCtx) {
  return headerLayout(data, ctx).height
    + (data.silent ? silentLayout(ctx).height : 0) + backgroundHeight(data, ctx);
}

export const turnProcessUnitDef = defineUnit<TurnProcessItem, { extraH: number }>({
  kind: 'turn-process',
  margin: { top: 4, bottom: 4 },
  vars: { extraH: HEADER_ROW_EXTRA_H },

  measure(data, ctx) { return ctx.theme.layout.agentConversation ? conversationHeight(data, ctx) : classicHeight(data, ctx); },

  Render(props) {
    const translate = useChatTranslator();
    const theme = useTheme();
    const commands = useCommands();
    const height = () => classicHeight(props.data, props.ctx.measureCtx!());
    const rowHeight = () => theme().layout.agentConversation ? conversationHeight(props.data, props.ctx.measureCtx!()) : height();
    // ViewState keeps the inverted flag inherited from the original store:
    // `isCollapsed(id) === true` means "toggled" (see view-state.ts).
    const expanded = () => turnProcessExpanded(props.data.live, props.ctx.viewState.isCollapsed(props.data.toggleId ?? props.data.id));

    // 跑着的时候每秒数一次;落定后不再数。
    // effect 只跟「该不该数」这一个布尔(memo 去重):流式期间 `props.data` 一直在换,直接读它的 effect
    // 会每来一片就重跑一次。定时器挂在那一次 effect 上(effect 内 onCleanup)⇒ 任何时刻至多一个。
    // ❌ 拿外层变量接 setInterval 的返回值:重跑会覆盖它,前一个再也清不掉,每秒一跳、永远活着,
    // 还把整棵已卸载的转录(ChatRoot + DOM)钉在内存里。
    // The turn was stamped on its session's machine: count on that clock (`conversationClock`), as ConversationProcess.
    const clock = () => commands().conversationClock?.() ?? Date.now();
    const [now, setNow] = createSignal(clock());
    const ticking = createMemo(() => !theme().layout.agentConversation && tickingHead(props.data));
    createEffect(() => {
      if (!ticking()) return;
      setNow(clock());
      const timer = setInterval(() => setNow(clock()), 1000);
      onCleanup(() => clearInterval(timer));
    });

    const header = () => headerLayout(props.data, props.ctx.measureCtx!());
    const label = () => turnProcessLabel(props.data, now(), translate, commands().conversationAgentName?.());

    return (
      <div
        data-slot="turn-process"
        data-turn-id={props.data.turnId}
        data-live={props.data.live ? 'true' : 'false'}
        data-expanded={expanded() ? 'true' : 'false'}
        class={turnProcessRow}
        style={{ height: `${rowHeight()}px` }}
      >
        <Show when={theme().layout.agentConversation} fallback={
          <div class={turnProcessLine} data-slot="tool-timeline-line">
            <div class={turnProcessHeaderSlot} role={props.data.sending ? 'status' : undefined}
              aria-label={props.data.sending ? label() : undefined}>
              <CollapseHeader
                id={props.data.toggleId ?? props.data.id}
                anchorId={props.data.id}
                collapsible={!props.data.placeholder && !props.data.empty}
                expanded={expanded()}
                active={props.data.live && !props.data.withBody}
                height={height()} wrap labelSize={theme().config.roles.body.size}
              >
                {label()}
              </CollapseHeader>
            </div>
          </div>
        }>
          <div class={conversationHeader} style={{ height: `${header().height}px`, 'column-gap': `${header().gap}px`, 'padding-bottom': `${header().gapBelow}px` }}>
            <Show when={header().name}>{name => <SenderName class={conversationName} name={name().text}
              style={{ 'max-width': `${header().nameLimit}px` }} target={conversationAgentTarget({ sessionId: commands().conversationAgentSession?.(), userId: commands().conversationAgentUserId?.() })} />}</Show>
            <Show when={header().wrap}><span class={conversationHeadBreak} aria-hidden="true" /></Show>
            <div class={`${conversationTime} ${conversationProcessLine}`} data-slot="tool-timeline-line" style={{ width: `${header().processWidth}px`, height: `${processButtonLayout(props.data, header().processCtx).height}px` }}>
              <ConversationProcess measureCtx={() => header().processCtx} process={props.data} anchorId={props.data.id} expanded={expanded()} />
              <ProcessBackgroundPill ownerId={props.data.id} ctx={{ ...props.ctx, measureCtx: () => header().processCtx }} />
            </div>
          </div>
        </Show>
        <Show when={theme().layout.agentConversation}><ProcessBackgroundList ownerId={props.data.id} ctx={props.ctx} /></Show>
        <Show when={theme().layout.agentConversation && props.data.silent}>
          <div data-slot="turn-silence" class={`${conversationTime} ${silentLine}`} style={{ height: `${silentLayout(props.ctx.measureCtx!()).height}px`, 'white-space': 'pre-wrap', 'line-height': '22px' }}>
            <span>{silentLayout(props.ctx.measureCtx!()).text}</span>
            <Show when={props.data.silentCopyText !== undefined}>
              <UserMessageActions itemId={props.data.id} text={props.data.silentCopyText!} generating={false} readOnly vars={{ footerH: CONVERSATION_FOOTER_H }} />
            </Show>
          </div>
        </Show>
      </div>
    );
  },
});
