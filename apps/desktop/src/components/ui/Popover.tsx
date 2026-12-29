/* eslint-disable react-refresh/only-export-components -- compound component namespace is intentional. */

import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Info } from '@/lib/icons'
import { popupMotion } from './variants'
import { menuSurface } from '@gugu/session-ui/styles/recipes/menu'
import { noteOverlayRequest } from '@/lib/localRendererDiagnostics'
import { OpenLayer, UiPortalContainerProvider, useUiPopupZIndex, useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { useProbedRef } from '@/lib/overlayOcclusion'

type ClassNameProp = { className?: string }

// @@@popover-variants - 原来只有 keyframe 进场,关闭是"直接消失"。改用 Base UI 的
// data-starting-style / data-ending-style 转场:退场也有 140ms,弹层从触发点长出、也缩回触发点。
const popoverPositioner = 'z-[var(--z-popover)] outline-none'
const popoverPopup = cn('box-border outline-none', popupMotion)

function Portal(props: PopoverPrimitive.Portal.Props) {
  // The surface's portal layer, as Dialog and Menu: a pop-out window's (aux-layers), else Base UI's document.body.
  return <PopoverPrimitive.Portal container={useUiPortalContainer()} {...props} />
}

export function PopoverRoot<Payload = unknown>({ onOpenChange, ...props }: PopoverPrimitive.Root.Props<Payload>) {
  return <PopoverPrimitive.Root<Payload> data-slot="popover" {...props} onOpenChange={(next, details) => {
    try { onOpenChange?.(next, details) } finally { noteOverlayRequest(details, 'app-popover', next) }
  }} />
}

export function PopoverTrigger<Payload = unknown>(props: PopoverPrimitive.Trigger.Props<Payload>) {
  return <PopoverPrimitive.Trigger<Payload> data-slot="popover-trigger" {...props} />
}

function Positioner({
  className,
  children,
  style,
  ...props
}: Omit<PopoverPrimitive.Positioner.Props, 'className' | 'style'> & ClassNameProp & { style?: CSSProperties }) {
  const zIndex = useUiPopupZIndex()
  return (
    <PopoverPrimitive.Positioner
      data-slot="popover-positioner"
      className={cn(popoverPositioner, className)}
      style={zIndex ? { zIndex, ...style } : style}
      {...props}
    >
      <OpenLayer />
      {/* The popover is a layer: what opens from it (a menu, a select) stacks above it, as from a sheet (Sheet.tsx). */}
      <UiPortalContainerProvider zIndex={zIndex ?? 'var(--z-popover)'}>{children}</UiPortalContainerProvider>
    </PopoverPrimitive.Positioner>
  )
}

function Popup({
  className,
  style,
  ref,
  ...props
}: Omit<PopoverPrimitive.Popup.Props, 'className' | 'style'> &
  ClassNameProp & {
    style?: CSSProperties
  }) {
  return (
    <PopoverPrimitive.Popup
      ref={useProbedRef('app-popover', ref)}
      data-slot="popover-popup"
      className={cn(popoverPopup, className)}
      style={style}
      {...props}
    />
  )
}

function Arrow({ className, ...props }: Omit<PopoverPrimitive.Arrow.Props, 'className'> & ClassNameProp) {
  return <PopoverPrimitive.Arrow className={className} {...props} />
}

function Close({
  className,
  ...props
}: Omit<PopoverPrimitive.Close.Props, 'className'> & ClassNameProp) {
  return <PopoverPrimitive.Close data-slot="popover-close" className={className} {...props} />
}

type PopoverPosition = Pick<PopoverPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset' | 'anchor' | 'collisionBoundary' | 'collisionAvoidance'>

/** `menu`: a popover that is a list to pick from (a filter, a device list) wears the menu's surface, not the card's. */
export function PopoverContent({ align = 'center', alignOffset = 0, side = 'bottom', sideOffset = 4, anchor, collisionBoundary, collisionAvoidance, menu, className, ...props }:
  ComponentProps<typeof Popup> & PopoverPosition & { menu?: boolean }) {
  return (
    <Portal>
      <Positioner align={align} alignOffset={alignOffset} side={side} sideOffset={sideOffset} anchor={anchor}
        collisionBoundary={collisionBoundary} collisionAvoidance={collisionAvoidance}>
        <Popup data-slot="popover-content" className={cn(menu ? cn('flex flex-col', menuSurface) : 'flex flex-col gap-4 overflow-hidden rounded-[var(--radius-surface)] bg-[var(--popover)] p-4 text-sm text-[var(--fg)] shadow-[var(--shadow-lift)]', className)} {...props} />
      </Positioner>
    </Portal>
  )
}

export function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return <PopoverPrimitive.Title data-slot="popover-title" className={cn('font-medium', className)} {...props} />
}

/** Explanations open on touch too, so they use a popover; on hover as well unless the caller wants a press. */
export function InfoTooltip({ label, content, contentClassName = 'max-w-xs', openOnHover = true }:
  { label: string; content: ReactNode; contentClassName?: string; openOnHover?: boolean }) {
  return (
    <PopoverRoot>
      <PopoverTrigger openOnHover={openOnHover} delay={150} aria-label={label}
        className="text-foreground-muted inline-flex h-4 w-4 items-center justify-center transition-colors hover:text-foreground active:opacity-70">
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </PopoverTrigger>
      {/* The settings portal layer is zero-width. Measure the words up to their own width limit. */}
      <PopoverContent side="top" className={cn('w-max gap-0 px-3 py-1 text-xs', contentClassName)}>{content}</PopoverContent>
    </PopoverRoot>
  )
}

/** Gugu popover composition: Base UI owns dismissal/positioning, call sites own content. */
export const Popover = {
  Root: PopoverRoot,
  Title: PopoverPrimitive.Title,
  Description: PopoverPrimitive.Description,
  Trigger: PopoverPrimitive.Trigger,
  createHandle: PopoverPrimitive.createHandle,
  Portal,
  Positioner,
  Popup,
  Close,
  Arrow,
}
