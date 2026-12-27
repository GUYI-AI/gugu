import { Dialog as DrawerPrimitive } from '@base-ui/react/dialog';
import type { ComponentProps, CSSProperties } from 'react';
import { UiPortalContainerProvider, useUiPopupZIndex, useUiPortalContainer, useKeyboardInsetRef } from '@gugu/session-ui/react/primitives';
import { useOverlayScrimRef, useProbedRef } from '@/lib/overlayOcclusion';
import { ModalSurfaceProvider } from '@renderer/lib/modal/modal-surface';
import { cn } from '@renderer/utils/utils';

export const DRAWER_SAFE_INSET_RIGHT = 'var(--spacing-lg)';

export function Drawer(props: DrawerPrimitive.Root.Props) {
  return <DrawerPrimitive.Root data-slot="sheet" {...props} />;
}

export function DrawerContent({
  className,
  children,
  side = 'right',
  style,
  ref,
  ...props
}: DrawerPrimitive.Popup.Props & { side?: 'top' | 'right' | 'bottom' | 'left' }) {
  const zIndex = useUiPopupZIndex();
  const container = useUiPortalContainer();
  const popupRef = useProbedRef('session-drawer', useKeyboardInsetRef(ref));
  const scrimRef = useOverlayScrimRef<HTMLDivElement>();

  return (
    <DrawerPrimitive.Portal data-slot="sheet-portal" container={container}>
      <DrawerPrimitive.Backdrop
        ref={scrimRef}
        data-slot="sheet-overlay"
        style={{ zIndex }}
        className="fixed inset-0 z-[var(--z-modal)] bg-[var(--bg-overlay-modal)] transition-opacity duration-[var(--dur-med)] data-ending-style:opacity-0 data-starting-style:opacity-0"
      />
      <DrawerPrimitive.Popup
        ref={popupRef}
        data-slot="sheet-content"
        data-side={side}
        style={{
          // #6597 Top and side drawers start below the window's own title-bar buttons.
          ...(side === 'bottom' ? {} : { top: 'var(--window-titlebar-height, 0px)' }),
          ...(side === 'right' || side === 'left' ? { height: 'auto' } : {}),
          zIndex,
          ...(style as CSSProperties | undefined),
        }}
        className={cn(
          'fixed z-[var(--z-modal)] flex flex-col gap-[var(--spacing-lg)] bg-[var(--card)] bg-clip-padding text-sm shadow-[var(--shadow-modal)]',
          'transition duration-[var(--dur-slow)] ease-in-out [-webkit-app-region:no-drag] data-ending-style:opacity-0 data-starting-style:opacity-0',
          // Only the corners that face the app use the dialog radius. The docked edge sits flush.
          'data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-[var(--phone-keyboard-inset,0px)] data-[side=bottom]:h-auto data-[side=bottom]:rounded-t-[var(--radius-dialog)] data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem]',
          'data-[side=left]:top-0 data-[side=left]:bottom-[var(--phone-keyboard-inset,0px)] data-[side=left]:left-0 data-[side=left]:w-3/4 data-[side=left]:rounded-r-[var(--radius-dialog)] data-[side=left]:sm:max-w-md data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem]',
          'data-[side=right]:top-0 data-[side=right]:bottom-[var(--phone-keyboard-inset,0px)] data-[side=right]:right-0 data-[side=right]:w-3/4 data-[side=right]:rounded-l-[var(--radius-dialog)] data-[side=right]:sm:max-w-xl data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem]',
          'data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:rounded-b-[var(--radius-dialog)] data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem]',
          className,
        )}
        {...props}
      >
        <UiPortalContainerProvider zIndex={zIndex ?? 'var(--z-modal)'}>
          <ModalSurfaceProvider>{children}</ModalSurfaceProvider>
        </UiPortalContainerProvider>
      </DrawerPrimitive.Popup>
    </DrawerPrimitive.Portal>
  );
}

export function DrawerFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        'mt-auto flex flex-col gap-[var(--spacing-sm)] border-t border-[var(--border-subtle)] p-[var(--spacing-lg)]',
        className,
      )}
      {...props}
    />
  );
}
