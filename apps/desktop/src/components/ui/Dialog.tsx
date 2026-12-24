/* eslint-disable react-refresh/only-export-components -- compound component namespace is intentional. */

import { useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { cn } from '@/lib/cn'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { noteOverlayRequest } from '@/lib/localRendererDiagnostics'
import { useProbedRef } from '@/lib/overlayOcclusion'
import { X } from '@/lib/icons'
import { useBackLayer } from './sheetStack'

type ClassNameProp = { className?: string }


function DialogRoot({ children, open, onOpenChange, onOpenChangeComplete, ...props }: DialogPrimitive.Root.Props) {
  // Keep the last committed portal until Base UI finishes closing.
  const [retained, setRetained] = useState(() => children)
  useLayoutEffect(() => { if (open && children != null) setRetained(() => children) }, [open, children])
  const actions = useDialogBackLayer(open, props.defaultOpen)
  return <DialogPrimitive.Root {...props} actionsRef={actions.ref} open={open} onOpenChange={(next, details) => {
    actions.changed(next)
    try { onOpenChange?.(next, details) } finally { noteOverlayRequest(details, 'app-dialog', next) }
  }} onOpenChangeComplete={(next) => {
    if (!next && open) return
    if (!next) setRetained(null)
    onOpenChangeComplete?.(next)
  }}>{children ?? retained}</DialogPrimitive.Root>
}

/**
 * A dialog over a phone page is a back layer (ui/sheetStack.ts), as Menu and Sheet are: the Android back key and the phone
 * web's browser back close it as its own close does. ❌ Left to each caller: a dialog that forgot it let back fall to the page
 * under it, which left the page with the dialog still on it (Settings → Model). Controlled: `open`; uncontrolled: onOpenChange.
 */
export function useDialogBackLayer(open: boolean | undefined, defaultOpen: boolean | undefined) {
  const ref = useRef<DialogPrimitive.Root.Actions>(null)
  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(defaultOpen))
  useBackLayer((open ?? uncontrolledOpen) ? () => ref.current?.close() : undefined)
  return { ref, changed: setUncontrolledOpen }
}

function DialogPortal(props: DialogPrimitive.Portal.Props) {
  const container = useUiPortalContainer()
  return <DialogPrimitive.Portal container={container} {...props} />
}

function DialogBackdrop({
  className,
  ...props
}: Omit<DialogPrimitive.Backdrop.Props, 'className'> & ClassNameProp) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-backdrop"
      className={cn('gg-dialog-backdrop', className)}
      {...props}
    />
  )
}

function DialogViewport({
  className,
  ...props
}: Omit<DialogPrimitive.Viewport.Props, 'className'> & ClassNameProp) {
  return (
    <DialogPrimitive.Viewport
      data-slot="dialog-viewport"
      className={cn('gg-dialog-viewport', className)}
      {...props}
    />
  )
}

function DialogPopup({
  className,
  ref,
  probeOwner = 'app-dialog',
  ...props
}: Omit<DialogPrimitive.Popup.Props, 'className'> & ClassNameProp & { probeOwner?: string }) {
  return (
    <DialogPrimitive.Popup
      ref={useProbedRef(probeOwner, ref)}
      data-slot="dialog-popup"
      className={cn('gg-dialog-popup', className)}
      {...props}
    />
  )
}

export function DialogSurface({ className, ...props }: ComponentProps<typeof DialogPopup>) {
  return <DialogPopup className={cn('pointer-events-auto flex w-full flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--border)] bg-[var(--card)] text-[length:var(--font-body)] text-[var(--fg)] shadow-[var(--shadow-dialog)] outline-none', className)} {...props} />
}

function DialogTitle({
  className,
  ...props
}: Omit<DialogPrimitive.Title.Props, 'className'> & ClassNameProp) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('gg-dialog-title', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: Omit<DialogPrimitive.Description.Props, 'className'> & ClassNameProp) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('gg-dialog-description', className)}
      {...props}
    />
  )
}

function DialogClose({
  className,
  ...props
}: Omit<DialogPrimitive.Close.Props, 'className'> & ClassNameProp) {
  return (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      className={cn('gg-dialog-close', className)}
      {...props}
    />
  )
}

function DialogHeader({ children, closeLabel, showCloseButton = true, className, contentClassName, ...props }:
  ComponentProps<'div'> & { closeLabel: string; showCloseButton?: boolean; contentClassName?: string }) {
  return (
    <div data-slot="dialog-header" className={cn('flex shrink-0 items-center justify-between gap-2 p-6', className)} {...props}>
      <div className={cn('flex items-center gap-2', contentClassName)}>{children}</div>
      {showCloseButton && <DialogClose aria-label={closeLabel} className="inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]">
        <X size={16} aria-hidden />
      </DialogClose>}
    </div>
  )
}

/**
 * Gugu-owned dialog composition layer.
 *
 * Base UI owns interaction semantics and accessibility. Call sites own product flow,
 * while Gugu CSS classes/tokens own every visual decision. Keeping this wrapper local
 * gives us a shadcn-style component surface without inheriting a third-party skin.
 */
export const Dialog = {
  Root: DialogRoot,
  Portal: DialogPortal,
  Backdrop: DialogBackdrop,
  Viewport: DialogViewport,
  Popup: DialogPopup,
  Surface: DialogSurface,
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Close: DialogClose,
}
