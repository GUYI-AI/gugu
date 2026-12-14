/* eslint-disable react-refresh/only-export-components -- compound component namespace is intentional. */

import { PreviewCard as PreviewCardPrimitive } from '@base-ui/react/preview-card'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { useUiPopupZIndex, useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import type { RowHoverCardController } from './rowHoverCardController'

type Side = 'top' | 'right' | 'bottom' | 'left'

function HoverCardContent({ anchor, align, side = 'right', sideOffset, surfaceClassName, className, children, ...props }:
  Omit<PreviewCardPrimitive.Popup.Props, 'className'> &
  Pick<PreviewCardPrimitive.Positioner.Props, 'anchor' | 'align' | 'side' | 'sideOffset'> &
  { className?: string; surfaceClassName?: string }) {
  const zIndex = useUiPopupZIndex()
  return (
    <PreviewCardPrimitive.Portal container={useUiPortalContainer()}>
      <PreviewCardPrimitive.Positioner anchor={anchor} side={side} sideOffset={sideOffset} align={align} collisionPadding={8} className="isolate z-[var(--z-popover)]" style={zIndex ? { zIndex } : undefined}>
        <PreviewCardPrimitive.Popup className={cn(
          'origin-(--transform-origin) outline-hidden',
          'duration-[var(--dur-fast)] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95',
          'data-[side=right]:slide-in-from-left-2 data-[side=left]:slide-in-from-right-2 data-[side=top]:slide-in-from-bottom-2 data-[side=bottom]:slide-in-from-top-2',
          'motion-reduce:animate-none', className,
        )} {...props}>
          <div className={cn('overflow-hidden rounded-[var(--radius-surface)] bg-[var(--popover)] text-sm text-[var(--fg)] shadow-[var(--shadow-lift)]', surfaceClassName)}>{children}</div>
        </PreviewCardPrimitive.Popup>
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  )
}

export const HoverCard = { Root: PreviewCardPrimitive.Root, Trigger: PreviewCardPrimitive.Trigger, Content: HoverCardContent }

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
      {/* Transparent padding bridges the gap so the pointer can walk from the row to the card. */}
      <HoverCard.Content
        anchor={anchor} side={side} align={align}
        // Keep the rail's 16px resize strip clear of the read-only avatar preview.
        sideOffset={card.list === 'sidebar-rail' ? 16 : undefined}
        data-row-hover-card={card.list} data-row-hover-key={rowKey} data-occludes-browser-page=""
        role="dialog" aria-label={label}
        onPointerLeave={(event) => card.leave(rowKey, event.relatedTarget)}
        className="data-[side=right]:pl-2 data-[side=left]:pr-2 data-[side=top]:pb-2 data-[side=bottom]:pt-2"
        surfaceClassName={className}
      >
        {children}
      </HoverCard.Content>
    </HoverCard.Root>
  )
}
