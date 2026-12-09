/** @jsxImportSource solid-js */
import { createSignal, createUniqueId, Show } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import type { ChatMessage } from '@session-chat/model';
import { conversationProcessButton, conversationProcessChevron, conversationQuotePreview } from './conversation-message.css';
import { memoryReferenceRow } from './message.css';

export function memoryReferenceCount(item: ChatMessage): number {
  const n = item.role === 'assistant' && item._meta?.guguMemoryCitationCount;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export const memoryReferenceHeight = (item: ChatMessage) => memoryReferenceCount(item) ? 24 : 0;

/** The provider's memory store has no shareable original. Never construct a link from its payload. */
export function MemoryReference(props: { item: ChatMessage }) {
  const translate = useChatTranslator();
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let explanation: HTMLDivElement | undefined;
  return <Show when={memoryReferenceCount(props.item)}>{count =>
    <div class={memoryReferenceRow} data-slot="memory-reference">
      <button type="button" class={conversationProcessButton} aria-expanded={open()} aria-controls={id}
        onClick={e => {
          if (!explanation) return;
          const box = e.currentTarget.getBoundingClientRect();
          explanation.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - 336))}px`;
          explanation.style.top = `${Math.max(4, Math.min(box.bottom + 2, window.innerHeight - 60))}px`;
          explanation.togglePopover();
        }}>
        <span aria-hidden="true" class={conversationProcessChevron}>›</span>
        {translate(count() === 1 ? 'transcript.memoryReferenceOne' : 'transcript.memoryReferences', { count: count() })}
      </button>
      <div id={id} ref={explanation} popover="auto" class={conversationQuotePreview}
        style={{ position: 'fixed', margin: 0 }} ontoggle={e => setOpen(e.newState === 'open')}>
        {translate('transcript.memoryReferenceUnavailable')}
      </div>
    </div>
  }</Show>;
}
