import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import * as React from 'react';
import { UiPortalContainerProvider, useUiPopupZIndex } from '@gugu/session-ui/react/primitives';
import { Dialog as CommonDialog, useDialogBackLayer } from '@/components/ui/Dialog';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { cn } from '@renderer/utils/utils';
import { noteOverlayRequest } from '@/lib/localRendererDiagnostics';
import { DIALOG_SCROLL_BODY } from '@renderer/lib/modal/modal-chrome';
import { ModalSurfaceProvider } from '@renderer/lib/modal/modal-surface-context';

function Dialog({ onOpenChange, ...props }: DialogPrimitive.Root.Props) {
  const actions = useDialogBackLayer(props.open, props.defaultOpen);
  return <DialogPrimitive.Root data-slot="dialog" {...props} actionsRef={actions.ref} onOpenChange={(next, details) => {
    actions.changed(next);
    try { onOpenChange?.(next, details) } finally { noteOverlayRequest(details, 'session-dialog', next) }
  }} />;
}

function DialogPortal(props: React.ComponentProps<typeof CommonDialog.Portal>) {
  return <CommonDialog.Portal data-slot="dialog-portal" {...props} />;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof CommonDialog.Backdrop>) {
  return (
    <CommonDialog.Backdrop
      style={{ zIndex: useUiPopupZIndex() }}
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 isolate z-[var(--z-modal)] bg-[var(--bg-overlay-soft)] duration-[var(--dur-fast)]  data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
        className
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommonDialog.Surface>) {
  const zIndex = useUiPopupZIndex();
  return (
    <DialogPortal>
      <DialogOverlay />
      <CommonDialog.Surface
        style={{ zIndex }}
        data-slot="dialog-content"
        onKeyDownCapture={(e) => {
          if ((e.metaKey || e.ctrlKey || e.altKey) && e.key === 'Enter') {
            e.preventDefault();
          }
        }}
        className={cn(
          'fixed top-[calc((100dvh-var(--phone-keyboard-inset,0px))/2)] left-1/2 z-[var(--z-modal)] max-h-[calc(100dvh-var(--phone-keyboard-inset,0px)-2rem)] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 duration-[var(--dur-fast)] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 sm:max-w-lg',
          DIALOG_SCROLL_BODY,
          className
        )}
        {...props}
      >
        {/* @@@modal-surface: what opens from inside this dialog (a menu, a confirmation) goes one layer above it, and a
            registered modal asked for here (useSurfaceModal / useConfirm) opens as a nested dialog in it. */}
        <UiPortalContainerProvider zIndex={zIndex ?? 'var(--z-modal)'}>
          <ModalSurfaceProvider>{children}</ModalSurfaceProvider>
        </UiPortalContainerProvider>
      </CommonDialog.Surface>
    </DialogPortal>
  );
}

function DialogHeader({
  className,
  ...props
}: Omit<React.ComponentProps<typeof CommonDialog.Header>, 'closeLabel' | 'contentClassName'>) {
  return <CommonDialog.Header closeLabel={translateSessionMessage('common.close')} contentClassName={className} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex shrink-0 flex-col-reverse gap-2 p-3 border-t border-border bg-background-quaternary-1 sm:flex-row sm:justify-end',
        className
      )}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof CommonDialog.Title>) {
  return (
    <CommonDialog.Title
      // @@@type-role (Refs #6106) — 原来是 `text-xs` + tertiary-passive:比自己的 Description
      // (text-sm + muted)小一档又淡一档,层级是倒的。弹层里要有一个明显的主对象。
      className={cn('text-[length:var(--font-title)] font-medium', className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof CommonDialog.Description>) {
  return (
    <CommonDialog.Description
      className={cn(
        'leading-relaxed text-[var(--text-secondary)] *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground',
        className
      )}
      {...props}
    />
  );
}

export function DialogContentArea({
  className,
  children,
  ...props
}: {
  className?: string;
  children: React.ReactNode;
} & React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 w-full min-h-0 overflow-y-auto p-6 pt-0 focus-visible:outline-none',
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
};
