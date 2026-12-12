/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useChatTranslator } from '@session-chat/localization';
import { conversationQuote, conversationQuotePreview, conversationReference } from './conversation-message.css';
import { sourcePreview, mountSourcePreview } from '@session-chat/lib/source-preview';
import { citationFrame, sourcePreviewBody, sourcePreviewTwoLines } from '@session-chat/styles/source-preview.css';

/** `head` says who (and where) the quoted message is from; `text` is its words. */
export function ConversationReplyReference(props: { itemId: string; text: string; head?: string }) {
  const commands = useCommands(), translate = useChatTranslator();
  const [root, setRoot] = createSignal<HTMLSpanElement>();
  const [open, setOpen] = createSignal(false), [touch, setTouch] = createSignal(false);
  const label = () => translate('transcript.showOriginalMessage');
  const navigate = () => commands().onConversationReply?.(props.itemId);
  const preview = createMemo(() => open() ? sourcePreview(props.head ? `${props.head}\n\n${props.text}` : props.text) : null);
  const [previewRoot, setPreviewRoot] = createSignal<HTMLDivElement>();
  createEffect(() => { const root = previewRoot(), content = preview(); if (root && content) onCleanup(mountSourcePreview(root, content.truncated)); });
  createEffect(() => {
    const element = root(), mount = commands().onTooltipMount, itemId = props.itemId, text = props.text, head = props.head;
    if (!element || !mount) return;
    const cleanup = mount({ root: element, text, ...(head ? { head } : {}), originalLabel: label(), onOpenOriginal: () => commands().onConversationReply?.(itemId) });
    if (cleanup) onCleanup(cleanup);
  });
  return <span ref={setRoot} class={conversationReference} data-slot="conversation-reference"
    onPointerLeave={() => { if (!touch()) setOpen(false); }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
    <Show when={!commands().onTooltipMount}>
      <button type="button" class={conversationQuote} data-slot="conversation-quote" aria-label={label()}
        disabled={!commands().onConversationReply} aria-expanded={open()}
        onPointerEnter={event => { if (event.pointerType !== 'touch') setOpen(true); }}
        onPointerDown={event => setTouch(event.pointerType === 'touch')}
        onFocus={() => { if (!touch()) setOpen(true); }} onClick={event => { event.stopPropagation(); if (touch()) setOpen(!open()); else navigate(); }}>
        {/* The chat's reply glyph: session-ui icon-bodies.ts `Reply`, kept here as this package's other glyphs are (it cannot import session-ui). */}
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="m9.5 17l-5-5l5-5m-5 5h10c1.667 0 5 1 5 5" /></svg>
      </button>
      <Show when={open()}><Portal><div class={conversationQuotePreview} data-slot="conversation-quote-preview" role="dialog" aria-label={label()}
        style={{ position: 'fixed', top: `${root()?.getBoundingClientRect().bottom ?? 0}px`, left: `${Math.min(root()?.getBoundingClientRect().left ?? 0, Math.max(0, window.innerWidth - 336))}px` }}>
        <div class={citationFrame} role="button" tabIndex={0} data-slot="conversation-quote-preview-content" onClick={navigate}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate(); } }}>
          <div ref={setPreviewRoot} class={`${sourcePreviewBody} ${sourcePreviewTwoLines}`} data-conversation-source-markdown innerHTML={preview()?.html ?? ''} />
        </div>
      </div></Portal></Show>
    </Show>
  </span>;
}
