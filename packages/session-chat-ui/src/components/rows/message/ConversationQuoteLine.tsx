/** @jsxImportSource solid-js */
import { Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useChatTranslator } from '@session-chat/localization';
import { conversationQuoteLine, conversationQuoteLineFallback } from './conversation-message.css';
import { QUOTE_LINE_GAP, QUOTE_LINE_HEIGHT, type ConversationQuoteLine as Line } from './conversation-quote-line';

/**
 * The message a bubble replies to, as the line at the bubble's top (@@@conversation-quote-line), in the room the row's
 * measure keeps for it. The host paints its own one-line quote there (`onQuoteLineMount`); pressing it goes to that
 * message. A transcript without a host shows the same words as plain text, a button when it can go to the message.
 */
export function ConversationQuoteLine(props: { line: Line; itemId: string; mine: boolean; sentReply?: { chat_id: string; id: string } }) {
  const commands = useCommands(), translate = useChatTranslator();
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const shown = () => props.line.sender ? `${props.line.sender}: ${props.line.text}` : props.line.text;
  const open = () => { const go = commands().onConversationReply; return go ? () => go(props.itemId) : undefined; };
  createEffect(() => {
    const element = root(), mount = commands().onQuoteLineMount;
    if (!element || !mount) return;
    const sent = props.sentReply;
    // Keep the receipt reader mounted while the resolved words change the bubble's measured width.
    const line = sent ? { sentReply: { chatId: sent.chat_id, messageId: sent.id }, sender: null, text: '' }
      : { sender: props.line.sender, text: props.line.text, messageId: props.line.messageId, onOpen: open() };
    const cleanup = mount({ root: element, ...line, mine: props.mine, label: translate('transcript.showOriginalMessage') });
    if (cleanup) onCleanup(cleanup);
  });
  return <div ref={setRoot} class={conversationQuoteLine} data-slot="conversation-quote-line"
    style={{ height: `${QUOTE_LINE_HEIGHT}px`, 'margin-bottom': `${QUOTE_LINE_GAP}px` }}>
    <Show when={!commands().onQuoteLineMount}>
      <Show when={open()} fallback={<span class={conversationQuoteLineFallback}>{shown()}</span>}>{go =>
        <button type="button" class={conversationQuoteLineFallback} data-slot="conversation-quote-open" title={translate('transcript.showOriginalMessage')}
          onClick={event => { event.stopPropagation(); go()(); }}>{shown()}</button>}</Show>
    </Show>
  </div>;
}
