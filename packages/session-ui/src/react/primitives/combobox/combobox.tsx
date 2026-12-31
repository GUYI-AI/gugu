import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox';
import { useUiPortalContainer, useUiPopupZIndex } from '@session-ui/react/lib/portal-container';
import { ScrollContainer } from '@session-ui/react/primitives/scroll-container';
import { cx } from '@session-ui/styles/utilities/cx';
import { Check, Search } from '../../../icons'
import * as React from 'react';
import type { FixedDataSlotProps } from '../fixed-data-slot';
import * as styles from './combobox.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { OpenLayer } from '@session-ui/react/primitives/open-layer';

/** A form can align its pickers even when their triggers are portaled from another control. */
const Layout = React.createContext<{
  side: 'top' | 'bottom';
  align: 'start' | 'end';
  sideOffset: number;
  className: string;
} | null>(null);

const ComboboxRoot = ComboboxPrimitive.Root;

function ComboboxTrigger({
  className,
  children,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Trigger.Props>) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cx(styles.comboboxTrigger, className)}
      {...props}
    >
      {children}
    </ComboboxPrimitive.Trigger>
  );
}

/** The search field at the top of the list: the menu's search field (@@@one-menu-look), with its magnifier. */
function ComboboxInput({ className, ...props }: FixedDataSlotProps<ComboboxPrimitive.Input.Props>) {
  return (
    <div className={cx(menu.menuSearch, styles.comboboxSearch, typeof className === 'string' ? className : undefined)}>
      <Search size={14} aria-hidden />
      <ComboboxPrimitive.Input className={menu.menuSearchInput} {...props} />
    </div>
  );
}

function ComboboxContent({
  className,
  side = 'bottom',
  sideOffset = 6,
  align = 'start',
  alignOffset = 0,
  anchor,
  collisionAvoidance,
  positionerStyle,
  finalFocus = false,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Popup.Props> &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    'side' | 'align' | 'sideOffset' | 'alignOffset' | 'anchor' | 'collisionAvoidance'
  > & {
    positionerStyle?: React.CSSProperties;
  }) {
  const layout = React.useContext(Layout);
  const portalContainer = useUiPortalContainer();
  const zIndex = useUiPopupZIndex();
  return (
    <ComboboxPrimitive.Portal container={portalContainer}>
      <ComboboxPrimitive.Positioner
        side={layout?.side ?? side}
        sideOffset={layout?.sideOffset ?? sideOffset}
        align={layout?.align ?? align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
        className={styles.positioner}
        style={{ zIndex, ...positionerStyle }}
      >
        <OpenLayer />
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          data-chips={!!anchor}
          finalFocus={finalFocus}
          className={cx('surface-elevated', menu.menuSurface, menu.menuLongList, styles.comboboxContent, className, layout?.className)}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({
  className,
  children,
  after,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.List.Props> & {
  /**
   * Content that scrolls with the list and ends it, but is not one of its options (a menu's last actions): outside
   * the list element, so it is never announced as an option or filtered, inside the same scroll area.
   */
  after?: React.ReactNode;
}) {
  return (
    // No cap of its own: the popup stops at the long-menu cap (@@@menu-long-list), and the list is what shrinks
    // (@@@combobox-clamped-footer).
    <ScrollContainer
      className={styles.comboboxListScroller}
      viewportClassName={styles.comboboxListViewport}
    >
      <ComboboxPrimitive.List
        data-slot="combobox-list"
        className={cx(styles.comboboxList, className)}
        {...props}
      >
        {children}
      </ComboboxPrimitive.List>
      {after}
    </ScrollContainer>
  );
}

function ComboboxItem({
  className,
  children,
  showCheck = true,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Item.Props> & { showCheck?: boolean }) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cx(menu.menuRow, className)}
      {...props}
    >
      {children}
      {/* The chosen row's check at the row end, as every menu's (@@@one-menu-look). */}
      {showCheck && <ComboboxPrimitive.ItemIndicator render={<Check size={16} aria-hidden className={menu.menuRowCheck} />} />}
    </ComboboxPrimitive.Item>
  );
}

/** A titled group; the title is a prop because Combobox.GroupLabel throws outside a Combobox.Group. */
function ComboboxGroup({
  className,
  label,
  children,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Group.Props> & { label?: React.ReactNode }) {
  return (
    <ComboboxPrimitive.Group data-slot="combobox-group" className={cx(className)} {...props}>
      {label ? (
        <ComboboxPrimitive.GroupLabel data-slot="combobox-label" className={menu.menuGroupLabel}>
          {label}
        </ComboboxPrimitive.GroupLabel>
      ) : null}
      {children}
    </ComboboxPrimitive.Group>
  );
}

function ComboboxCollection({
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Collection.Props>) {
  return <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />;
}

function ComboboxSeparator({
  className,
  ...props
}: FixedDataSlotProps<ComboboxPrimitive.Separator.Props>) {
  return (
    <ComboboxPrimitive.Separator
      data-slot="combobox-separator"
      className={cx(menu.menuSeparator, className)}
      {...props}
    />
  );
}

/** What the list says when nothing matches the search: a menu note, shown only while the popup is empty. */
function ComboboxEmpty({ className, ...props }: FixedDataSlotProps<ComboboxPrimitive.Empty.Props>) {
  return <ComboboxPrimitive.Empty data-slot="combobox-empty" className={cx(menu.menuNote, styles.comboboxEmpty, typeof className === 'string' ? className : undefined)} {...props} />;
}

export const Combobox = {
  Layout,
  Root: ComboboxRoot,
  Trigger: ComboboxTrigger,
  Input: ComboboxInput,
  Content: ComboboxContent,
  List: ComboboxList,
  Item: ComboboxItem,
  Group: ComboboxGroup,
  Collection: ComboboxCollection,
  Separator: ComboboxSeparator,
  Empty: ComboboxEmpty,
};
