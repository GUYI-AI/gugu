/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useViewShown } from '@session-chat/view-visibility';
import type { ChatMessage } from '@session-chat/model';
import { tickingHead } from '@session-chat/state/turn-fold';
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
  const ticking = createMemo(() => tickingHead(props.process) && shown());
  createEffect(() => {
    if (!ticking()) return;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const summary = () => processSummary(props.process, translate, now(), commands().conversationAgentName?.(), !props.measureCtx().theme.layout.phone);
  const notice = () => commands().conversationProcessNotice?.(props.process.id);
  const label = () => notice()?.text ?? (summary() || translate('transcript.thinkingAndExecution'));
  const collapsible = () => props.collapsible !== false && !props.process.empty;
  const layout = () => processButtonLayout(props.process, props.measureCtx());
  return <button type="button" class={conversationProcessButton} style={{ width: `${layout().width}px`, height: `${layout().height}px` }} data-conversation-process={props.process.id}
    data-live={props.process.live ? 'true' : 'false'}
    data-folded-read-ids={!props.expanded && props.process.foldedMessageIds ? JSON.stringify(props.process.foldedMessageIds) : undefined}
    disabled={!collapsible()} data-collapse-id={collapsible() ? props.process.toggleId ?? props.process.id : undefined} data-collapse-anchor={props.anchorId}
    aria-expanded={collapsible() ? props.expanded : undefined} aria-label={label()} title={props.process.sending ? undefined : label()}>
    <Show when={!props.measureCtx().theme.layout.phone || !props.process.live} fallback={<RunningGlyph class={processGlyphSlot} />}>
      <svg width="17" height="17" viewBox="0 0 24 22" fill="none" stroke="currentColor" stroke-width="1.4"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M11.5 4.5C10 2 6 2 5 5c-3-.2-4 3-2.5 5-2 2 .1 5 2.5 4.5-.2 3 4.5 4.5 6.5 2M11.5 4.5C13 2 17 2 18 5c3-.2 4 3 2.5 5 2 2-.1 5-2.5 4.5.2 3-4.5 4.5-6.5 2V4.5Z" />
        <path d="m6 7 2 2-1 3m9-5-2 2 1 3M8 9h7" /><circle cx="7" cy="13" r=".6" /><circle cx="16" cy="13" r=".6" />
      </svg>
    </Show>
    <span class={props.process.live ? runningText : undefined}
      style={{ 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'min-width': 0, 'line-height': '22px' }}>{summary()}</span>
    <Show when={notice()}>{value => <span data-agent-conversation-message={value().id}>{value().text}</span>}</Show>
    <Show when={collapsible() && props.measureCtx().theme.layout.phone}><span class={conversationProcessChevron} aria-hidden="true">›</span></Show>
  </button>;
}
