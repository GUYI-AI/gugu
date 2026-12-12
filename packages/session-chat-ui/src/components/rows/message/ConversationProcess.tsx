/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { formatElapsed } from '@session-chat/lib/format-elapsed';
import { useViewShown } from '@session-chat/view-visibility';
import type { ChatMessage } from '@session-chat/model';
import { liveHeadWithoutWork, untimedHead } from '@session-chat/state/turn-fold';
import { RunningGlyph } from '@session-chat/components/primitives/RunningGlyph';
import { runningText } from '@session-chat/styles/effects.css';
import type { MeasureCtx } from '@session-chat/core/define';
import { processButtonLayout, processSummary } from './process-row-layout';
import { conversationProcessButton, conversationProcessChevron, processGlyphSlot } from './conversation-message.css';

/** Completed thinking and execution, using the existing ChatRoot disclosure delegation. */
export function ConversationProcess(props: {
  process: NonNullable<ChatMessage['conversationProcess']>;
  anchorId: string;
  expanded: boolean;
  collapsible?: boolean;
  measureCtx: () => MeasureCtx;
}) {
  const translate = useChatTranslator();
  const commands = useCommands();
  const clock = () => commands().conversationClock?.() ?? Date.now();
  const [now, setNow] = createSignal(clock());
  // Off screen the clock stops; shown again it reads the time once and goes on (the hidden-surface contract).
  const shown = useViewShown();
  // Not working yet: the same words as every other layout, and a placeholder has no clock.
  const waiting = () => liveHeadWithoutWork(props.process, translate);
  const ticking = createMemo(() => !!props.process.live && !untimedHead(props.process) && props.process.startedAt !== undefined && shown());
  createEffect(() => {
    if (!ticking()) return;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const summary = () => {
    const { startedAt, endedAt, idleMs, live } = props.process;
    const end = live ? now() : endedAt;
    const elapsed = !untimedHead(props.process) && startedAt !== undefined && end !== undefined && Number.isFinite(startedAt) && Number.isFinite(end)
      ? formatElapsed(Math.max(0, end - startedAt - (idleMs ?? 0))) : null;
    // Owner's design 0: “1m14s · 10 步”, the duration followed by the count of folded rows.
    return processSummary(props.process, translate, elapsed);
  };
  const notice = () => commands().conversationProcessNotice?.(props.process.id);
  const label = () => notice()?.text ?? `${(waiting() ?? translate('transcript.thinkingAndExecution'))}${summary() ? `${translate('metadata.separator')}${summary()}` : ''}`;
  // 在跑:共用的运行字形代替大脑(占大脑那一格),字写「执行中 · 1m15s」;跑完换回大脑 + 用时。
  const collapsible = () => props.collapsible !== false && !props.process.empty;
  const layout = () => processButtonLayout(props.process, props.measureCtx());
  return <button type="button" class={conversationProcessButton} style={{ width: `${layout().width}px`, height: `${layout().height}px`, 'font-size': `${12 * (props.measureCtx().theme.config.metadataScale ?? 1)}px` }} data-conversation-process={props.process.id}
    data-live={props.process.live ? 'true' : 'false'}
    disabled={!collapsible()} data-collapse-id={collapsible() ? props.process.toggleId ?? props.process.id : undefined} data-collapse-anchor={props.anchorId}
    aria-expanded={collapsible() ? props.expanded : undefined} aria-label={label()} title={label()}>
    <Show when={!props.process.live} fallback={<><RunningGlyph class={processGlyphSlot} /><span class={runningText} style={{ display: 'inline-flex', 'flex-wrap': 'wrap', 'min-width': 0, 'line-height': `${22 * (props.measureCtx().theme.config.metadataScale ?? 1)}px` }}>
      <span style={{ 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'max-width': '100%' }}>{waiting() ?? translate('transcript.thinkingLive')}{summary() ? ' ' : ''}</span>
      <Show when={summary()}>{value => <span style={{ 'white-space': 'nowrap' }}>{value()}</span>}</Show>
    </span></>}>
      <svg width="17" height="17" viewBox="0 0 24 22" fill="none" stroke="currentColor" stroke-width="1.4"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M11.5 4.5C10 2 6 2 5 5c-3-.2-4 3-2.5 5-2 2 .1 5 2.5 4.5-.2 3 4.5 4.5 6.5 2M11.5 4.5C13 2 17 2 18 5c3-.2 4 3 2.5 5 2 2-.1 5-2.5 4.5.2 3-4.5 4.5-6.5 2V4.5Z" />
        <path d="m6 7 2 2-1 3m9-5-2 2 1 3M8 9h7" /><circle cx="7" cy="13" r=".6" /><circle cx="16" cy="13" r=".6" />
      </svg>
      <Show when={summary()}>{value => <span style={{ 'white-space': 'nowrap', 'line-height': `${22 * (props.measureCtx().theme.config.metadataScale ?? 1)}px` }}>{value()}</span>}</Show>
    </Show>
    <Show when={notice()}>{value => <span data-agent-conversation-message={value().id}>{value().text}</span>}</Show>
    <Show when={collapsible()}><span class={conversationProcessChevron} aria-hidden="true">›</span></Show>
  </button>;
}
