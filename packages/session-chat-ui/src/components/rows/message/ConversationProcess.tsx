/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useViewShown } from '@session-chat/view-visibility';
import type { ChatMessage } from '@session-chat/model';
import { tickingHead } from '@session-chat/state/turn-fold';
import { runningText } from '@session-chat/styles/effects.css';
import type { MeasureCtx } from '@session-chat/core/define';
import { processButtonLayout, processSummary } from './process-row-layout';
import { Lightbulb } from '../conversation-process/ProcessIcon';
import { conversationProcessButton, conversationProcessIcon } from './conversation-message.css';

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
  const summary = () => processSummary(props.process, translate, now(), commands().conversationAgentName?.());
  const notice = () => commands().conversationProcessNotice?.(props.process.id);
  const label = () => notice()?.text ?? (summary() || translate('transcript.thinkingAndExecution'));
  const collapsible = () => props.collapsible !== false && !props.process.empty;
  const layout = () => processButtonLayout(props.process, props.measureCtx());
  return <button type="button" class={conversationProcessButton} style={{ width: `${layout().width}px`, height: `${layout().height}px` }} data-conversation-process={props.process.id}
    data-live={props.process.live ? 'true' : 'false'}
    data-folded-read-ids={!props.expanded && props.process.foldedMessageIds ? JSON.stringify(props.process.foldedMessageIds) : undefined}
    disabled={!collapsible()} data-collapse-id={collapsible() ? props.process.toggleId ?? props.process.id : undefined} data-collapse-anchor={props.anchorId}
    aria-expanded={collapsible() ? props.expanded : undefined} aria-label={label()} title={props.process.sending ? undefined : label()}>
    <span aria-hidden="true" class={conversationProcessIcon}><Lightbulb /></span>
    <span class={props.process.live ? runningText : undefined}
      style={{ 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'min-width': 0, 'line-height': '22px' }}>{summary()}</span>
    <Show when={notice()}>{value => <span data-agent-conversation-message={value().id}>{value().text}</span>}</Show>
  </button>;
}
