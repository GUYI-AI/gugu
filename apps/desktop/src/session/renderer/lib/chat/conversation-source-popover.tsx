import { useRef } from 'react';
import { Popover } from '@/components/ui/Popover';
import { SourcePreview } from '@/components/markdown/SourcePreview';
import { Reply } from '@/lib/icons';

/** The chat's reply mark (its `Reply` glyph, as a group's reply shows it) alone opens the preview; touch opens it before the explicit source action navigates. */
export function ConversationSourcePopover(props: { text: string; label: string; onOpenOriginal: () => void }) {
  const touch = useRef(false);
  return <Popover.Root>
    <Popover.Trigger openOnHover delay={0} closeDelay={100} render={<button type="button" data-slot="conversation-quote"
      aria-label={props.label} className="inline-flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-inherit"
      onPointerDown={event => { touch.current = event.pointerType === 'touch'; }}
      onClick={event => { event.stopPropagation(); if (!touch.current) props.onOpenOriginal(); }}>
      <Reply size={14} aria-hidden />
    </button>} />
    <Popover.Portal><Popover.Positioner side="top" sideOffset={6} collisionPadding={8}>
      <Popover.Popup className="max-w-[min(320px,calc(100vw-16px))] rounded-lg border border-[var(--border)] bg-[var(--popover)] p-2 text-xs text-[var(--text-primary)] shadow-[var(--shadow-lift)]">
        <Popover.Title className="sr-only">{props.label}</Popover.Title>
        <div role="button" tabIndex={0} data-slot="conversation-quote-preview" className="min-w-0 cursor-pointer text-left"
          onClick={props.onOpenOriginal} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); props.onOpenOriginal(); } }}>
          <SourcePreview text={props.text} />
        </div>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
