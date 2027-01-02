import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import * as React from 'react';
import '@/components/ui/ask.css';
import { UiPortalContainerProvider, useUiPopupZIndex } from '@gugu/session-ui/react/primitives';
import { Dialog as CommonDialog } from '@/components/ui/Dialog';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { cn } from '@renderer/utils/utils';
import { noteOverlayRequest } from '@/lib/localRendererDiagnostics';
import { DIALOG_SCROLL_BODY, MODAL_POSITION_CLASSES } from '@renderer/lib/modal/modal-chrome';
import { ModalSurfaceProvider } from '@renderer/lib/modal/modal-surface-context';
import { useMoreBelow } from './use-more-below';

function Dialog({ onOpenChange, ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} onOpenChange={(next, details) => {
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
        'isolate z-[var(--z-modal)] bg-[var(--bg-overlay-soft)] duration-[var(--dur-fast)]  data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
        className
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  closeBesideWhenNested,
  ...props
}: React.ComponentProps<typeof CommonDialog.Surface> & {
  /** Opened inside another dialog, it gets no backdrop of its own and a press beside it closes nothing. A form that may
   * be left that way asks for one; a sign-in or authorization under way must not be dropped by a stray press. */
  closeBesideWhenNested?: boolean;
}) {
  const zIndex = useUiPopupZIndex();
  return (
    <DialogPortal>
      <DialogOverlay forceRender={closeBesideWhenNested} />
      <CommonDialog.Surface
        style={{ zIndex }}
        data-slot="dialog-content"
        onKeyDownCapture={(e) => {
          if ((e.metaKey || e.ctrlKey || e.altKey) && e.key === 'Enter') {
            e.preventDefault();
          }
        }}
        className={cn(
          MODAL_POSITION_CLASSES.center,
          'fixed left-1/2 z-[var(--z-modal)] max-w-[calc(100%-2rem)] -translate-x-1/2 duration-[var(--dur-fast)] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 sm:max-w-lg',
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
        'flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 pt-3 pb-5',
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
      className={cn('min-w-0 text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-balance [overflow-wrap:anywhere]', className)}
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

/** Its bottom inset and the footer's top one add up to the room above the buttons (the 8 also holds a last checkbox's hit area, which would scroll otherwise); `ask.css` sets the room under the title. */
export function DialogContentArea({
  className,
  children,
  ...props
}: {
  className?: string;
  children: React.ReactNode;
} & React.ComponentProps<'div'>) {
  const [box, setBox] = React.useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setBox}
      data-slot="dialog-body"
      data-more-below={useMoreBelow(box) || undefined}
      className={cn(
        'flex flex-col gap-3 w-full min-h-0 overflow-y-auto px-5 pt-2 pb-2 focus-visible:outline-none',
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
