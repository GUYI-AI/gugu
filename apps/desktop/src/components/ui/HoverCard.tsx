/* eslint-disable react-refresh/only-export-components -- compound component namespace is intentional. */

import { PreviewCard as PreviewCardPrimitive } from '@base-ui/react/preview-card'
import { useUiPopupZIndex, useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import type { CSSProperties } from 'react'
import { cn } from '@/lib/cn'

type ClassNameProp = { className?: string }

function Portal(props: PreviewCardPrimitive.Portal.Props) {
  return <PreviewCardPrimitive.Portal container={useUiPortalContainer()} {...props} />
}

function Positioner({
  className,
  style,
  ...props
}: Omit<PreviewCardPrimitive.Positioner.Props, 'className' | 'style'> & ClassNameProp & { style?: CSSProperties }) {
  const zIndex = useUiPopupZIndex()
  return (
    <PreviewCardPrimitive.Positioner
      className={cn('isolate z-[var(--z-popover)]', className)}
      style={zIndex ? { zIndex, ...style } : style}
      {...props}
    />
  )
}

function Popup({
  className,
  surfaceClassName,
  children,
  ...props
}: Omit<PreviewCardPrimitive.Popup.Props, 'className'> & ClassNameProp & { surfaceClassName?: string }) {
  return (
    <PreviewCardPrimitive.Popup
      className={cn(
        'origin-(--transform-origin) outline-hidden',
        'duration-[var(--dur-fast)] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95',
        'data-[side=right]:slide-in-from-left-2 data-[side=left]:slide-in-from-right-2 data-[side=top]:slide-in-from-bottom-2 data-[side=bottom]:slide-in-from-top-2',
        'motion-reduce:animate-none',
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          'overflow-hidden rounded-[var(--radius-surface)] bg-[var(--popover)] text-sm text-[var(--text-primary)] shadow-[var(--shadow-lift)]',
          surfaceClassName,
        )}
      >
        {children}
      </div>
    </PreviewCardPrimitive.Popup>
  )
}

export const HoverCard = {
  Root: PreviewCardPrimitive.Root,
  Trigger: PreviewCardPrimitive.Trigger,
  Portal,
  Positioner,
  Popup,
}
