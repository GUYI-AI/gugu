import type { ReactNode } from 'react'
import { HoverCard } from './HoverCard'
import type { RowHoverCardController } from './rowHoverCardController'

type Side = 'top' | 'right' | 'bottom' | 'left'

/**
 * The card: a lifted surface beside its row (radius-surface, one lift shadow, no ring or border, popover face). Host tokens
 * (`--popover`, `--radius-surface`, `--shadow-lift`), so it reads the same in the shell's tree and in the session page's.
 * Render it only while `useRowHoverCardOpen` says so; it unmounts on close, so there is no exit animation.
 * `anchor` is a getter: a virtual list re-render replaces the row's node, positioning against the old one measures a detached element.
 */
export function RowHoverCard({
  card,
  rowKey,
  anchor,
  side = 'right',
  align = 'start',
  label,
  className,
  children,
}: {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  side?: Side
  align?: 'start' | 'center' | 'end'
  /** The card's accessible name. */
  label: string
  /** Layout of the surface (width, padding); the surface itself is the card's. */
  className?: string
  children: ReactNode
}) {
  return (
    <HoverCard.Root
      open
      onOpenChange={(open) => {
        if (!open) card.close(rowKey)
      }}
    >
      <HoverCard.Portal>
        <HoverCard.Positioner anchor={anchor} side={side} align={align} collisionPadding={8}>
          {/* Flush against the row (no sideOffset): the visible 8px gap is the popup's transparent padding on the row's side.
              It is the card's, so the pointer walks from row to card without a pixel that is neither. */}
          <HoverCard.Popup
            data-row-hover-card={card.list}
            data-row-hover-key={rowKey}
            data-occludes-browser-page=""
            role="dialog"
            aria-label={label}
            onPointerLeave={(event) => card.leave(rowKey, event.relatedTarget)}
            className="data-[side=right]:pl-2 data-[side=left]:pr-2 data-[side=top]:pb-2 data-[side=bottom]:pt-2"
            surfaceClassName={className}
          >
            {children}
          </HoverCard.Popup>
        </HoverCard.Positioner>
      </HoverCard.Portal>
    </HoverCard.Root>
  )
}
