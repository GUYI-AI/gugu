import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { useUiPopupZIndex, useUiPortalContainer } from '@session-ui/react/lib/portal-container';
import { cx } from '@session-ui/styles/utilities/cx';
import * as menu from '@session-ui/styles/recipes/menu.css';
import type * as React from 'react';
import type { FixedDataSlotProps } from '../fixed-data-slot';
import { OpenLayer } from '../open-layer';

// The composer's menus opened from a button (a queued prompt's ⋯, the split button's choices). Their surface and rows
// are the one menu look (@@@one-menu-look, styles/recipes/menu.css.ts), the same as the app's menus.

function DropdownMenuRoot({ ...props }: FixedDataSlotProps<MenuPrimitive.Root.Props>) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuTrigger({ ...props }: FixedDataSlotProps<MenuPrimitive.Trigger.Props>) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

/**
 * `anchor`(默认)= 面板至少与触发器同宽;`content` = 宽度由内容决定,用 `--available-width` 兜住不出屏
 * (触发器窄而行里有长文字时用后者,否则字会被挤到折行)。
 */
const contentWidth: Record<'anchor' | 'content', React.CSSProperties> = {
  anchor: { width: 'var(--anchor-width)', minWidth: '12rem' },
  content: { width: 'max-content', maxWidth: 'var(--available-width)' },
};

function DropdownMenuContent({
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  width = 'anchor',
  className,
  style,
  ...props
}: FixedDataSlotProps<MenuPrimitive.Popup.Props> &
  Pick<MenuPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'> & {
    width?: 'anchor' | 'content';
  }) {
  const portalContainer = useUiPortalContainer();
  const zIndex = useUiPopupZIndex('var(--z-menu)');
  return (
    <MenuPrimitive.Portal container={portalContainer}>
      <MenuPrimitive.Positioner
        style={{ zIndex, isolation: 'isolate', outline: 'none' }}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={8}
      >
        <OpenLayer />
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cx('surface-elevated', menu.menuSurface, className)}
          style={typeof style === 'function' ? style : { ...contentWidth[width], ...style }}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function DropdownMenuItem({
  className,
  variant = 'default',
  ...props
}: FixedDataSlotProps<MenuPrimitive.Item.Props> & {
  variant?: 'default' | 'destructive';
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-variant={variant === 'destructive' ? 'danger' : 'default'}
      className={cx(menu.menuRow, className)}
      {...props}
    />
  );
}

export const DropdownMenu = {
  Root: DropdownMenuRoot,
  Trigger: DropdownMenuTrigger,
  Content: DropdownMenuContent,
  Item: DropdownMenuItem,
};
