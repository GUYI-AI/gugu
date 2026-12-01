import { useRef } from 'react';
import { Popover } from '@/components/ui/Popover';
import { MessageQuoteFrame } from '@/components/chat/MessageQuoteFrame';
import { Reply } from '@/lib/icons';
import '@/components/chat/chat-reply-quote.css';

/**
 * A task bubble's reply mark, drawn as a chat's reply is: the `Reply` glyph alone opens the preview, which is the chat's
 * own quote face (`MessageQuoteFrame`: who said it, then the opening of what was said) in the chat's reply popup. Touch
 * opens it before the explicit source action navigates.
 */
export function ConversationSourcePopover(props: { text: string; head?: string; label: string; onOpenOriginal: () => void }) {
  const touch = useRef(false);
  return <Popover.Root>
    <Popover.Trigger openOnHover delay={0} closeDelay={100} render={<button type="button" data-slot="conversation-quote"
      aria-label={props.label} className="inline-flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-inherit"
      onPointerDown={event => { touch.current = event.pointerType === 'touch'; }}
      onClick={event => { event.stopPropagation(); if (!touch.current) props.onOpenOriginal(); }}>
      <Reply size={14} aria-hidden />
    </button>} />
    <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={6} collisionPadding={8}>
      <Popover.Popup className="gg-chat-reply-popup p-2" data-chat-reply-preview-popup>
        <Popover.Title className="sr-only">{props.label}</Popover.Title>
        <div role="button" tabIndex={0} data-slot="conversation-quote-preview" className="gg-chat-reply-preview min-w-0 cursor-pointer text-left"
          onClick={props.onOpenOriginal} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); props.onOpenOriginal(); } }}>
          <MessageQuoteFrame mine={false} head={props.head ?? null} text={props.text} preview />
        </div>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
