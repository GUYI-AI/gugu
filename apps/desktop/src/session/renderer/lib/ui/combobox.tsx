import { Autocomplete as AutocompletePrimitive } from '@base-ui/react/autocomplete';
import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox';
import { CheckIcon, ChevronDown, XIcon } from '@/lib/icons'
import * as React from 'react';
import { useUiPortalContainer, OpenLayer } from '@gugu/session-ui/react/primitives';
import { Button } from '@renderer/lib/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@renderer/lib/ui/input-group';
import { cn } from '@/lib/cn';
import { controlShell, controlShellFocusWithin, selectTriggerClassName } from '@/components/ui/variants';
import { menuRowClassName, menuSurfaceClassName, useMenuLayerStyle } from '@/components/ui/Menu';
import { useProbedRef } from '@/lib/overlayOcclusion';
import { menuGroupLabel } from '@gugu/session-ui/styles/recipes/menu';
const Combobox = ComboboxPrimitive.Root;
/** Free text with the items as suggestions: Base UI's Autocomplete root drives the same Content, List, Item and Empty parts. */
const Autocomplete = AutocompletePrimitive.Root;
/** The bare input part, for a field that keeps the look of a plain `Input` (pass it as `render`). */
const ComboboxBareInput = ComboboxPrimitive.Input;

function ComboboxValue({ ...props }: ComboboxPrimitive.Value.Props) {
  return <ComboboxPrimitive.Value data-slot="combobox-value" {...props} />;
}

/** `variant="select"`: a form control, drawn as the closed Select is; without it the caller draws the trigger. */
function ComboboxTrigger({ className, children, variant, ...props }: ComboboxPrimitive.Trigger.Props & { variant?: 'select' }) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cn(variant === 'select' && selectTriggerClassName, "[&_svg:not([class*='size-'])]:size-4", className)}
      {...props}
    >
      {variant === 'select' ? (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-left">{children}</span>
          <ChevronDown aria-hidden className="size-4 text-foreground-muted" />
        </>
      ) : children}
    </ComboboxPrimitive.Trigger>
  );
}

function ComboboxClear({ className, ...props }: ComboboxPrimitive.Clear.Props) {
  return (
    <ComboboxPrimitive.Clear
      data-slot="combobox-clear"
      render={<InputGroupButton variant="ghost" size="icon-xs" />}
      className={className}
      {...props}
    >
      <XIcon className="pointer-events-none" />
    </ComboboxPrimitive.Clear>
  );
}

function ComboboxInput({
  className,
  children,
  disabled = false,
  showTrigger = true,
  showClear = false,
  leftAddon,
  rightAddon,
  inputRef,
  ...props
}: ComboboxPrimitive.Input.Props & {
  showTrigger?: boolean;
  showClear?: boolean;
  leftAddon?: React.ReactNode;
  rightAddon?: React.ReactNode;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <InputGroup
      className={cn(
        // At the head of a popup it is a strip, not a box: its one line is the list's divider and never changes.
        'w-auto in-data-[slot=combobox-content]:border-[var(--border)]! in-data-[slot=combobox-content]:outline-none!',
        className
      )}
    >
      {leftAddon && <InputGroupAddon align="inline-start">{leftAddon}</InputGroupAddon>}
      <ComboboxPrimitive.Input
        render={<InputGroupInput ref={inputRef} disabled={disabled} />}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        {rightAddon}
        {showClear && <ComboboxClear disabled={disabled} />}
        {showTrigger && (
          <InputGroupButton
            size="icon-xs"
            variant="ghost"
            render={<ComboboxTrigger />}
            data-slot="input-group-button"
            className="[[data-slot=combobox-clear]~&]:hidden data-pressed:bg-transparent"
            disabled={disabled}
          />
        )}
      </InputGroupAddon>
      {children}
    </InputGroup>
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
  finalFocus = false,
  ref,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    'side' | 'align' | 'sideOffset' | 'alignOffset' | 'anchor' | 'collisionAvoidance'
  >) {
  return (
    <ComboboxPrimitive.Portal container={useUiPortalContainer()}>
      <ComboboxPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
        className="isolate z-[var(--z-menu)]"
        style={useMenuLayerStyle()}
      >
        <OpenLayer />
        <ComboboxPrimitive.Popup
          ref={useProbedRef('session-combobox', ref)}
          data-slot="combobox-content"
          data-chips={!!anchor}
          finalFocus={finalFocus}
          className={cn(
            menuSurfaceClassName, 'group/combobox-content relative w-(--anchor-width) max-w-(--available-width) min-w-(--anchor-width) overflow-hidden *:data-[slot=input-group]:m-0 *:data-[slot=input-group]:h-9 *:data-[slot=input-group]:rounded-none *:data-[slot=input-group]:border-x-0 *:data-[slot=input-group]:border-t-0 *:data-[slot=input-group]:shadow-none',
            className
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn(
        'no-scrollbar max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--available-height)---spacing(9)))] scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0',
        className
      )}
      {...props}
    />
  );
}

function ComboboxItem({
  className,
  children,
  showCheck = true,
  ...props
}: ComboboxPrimitive.Item.Props & { showCheck?: boolean }) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        menuRowClassName, 'data-[selected]:bg-[var(--selected)]',
        className
      )}
      {...props}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none ml-auto flex size-3.5 shrink-0 items-center justify-center" />
        }
      >
        {showCheck && (
          <CheckIcon className="pointer-events-none" absoluteStrokeWidth strokeWidth={3} />
        )}
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

/** A titled group; the title is a prop because Combobox.GroupLabel throws outside a Combobox.Group. */
function ComboboxGroup({
  className,
  label,
  children,
  ...props
}: ComboboxPrimitive.Group.Props & { label?: React.ReactNode }) {
  return (
    <ComboboxPrimitive.Group data-slot="combobox-group" className={className} {...props}>
      {label ? (
        <ComboboxPrimitive.GroupLabel data-slot="combobox-label" className={menuGroupLabel}>
          {label}
        </ComboboxPrimitive.GroupLabel>
      ) : null}
      {children}
    </ComboboxPrimitive.Group>
  );
}

function ComboboxCollection({ ...props }: ComboboxPrimitive.Collection.Props) {
  return <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />;
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn(
        'hidden w-full justify-center py-2 text-center text-sm text-foreground-muted group-data-empty/combobox-content:flex',
        className
      )}
      {...props}
    />
  );
}

function ComboboxChips({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof ComboboxPrimitive.Chips> & ComboboxPrimitive.Chips.Props) {
  return (
    <ComboboxPrimitive.Chips
      data-slot="combobox-chips"
      className={cn(
        controlShell, controlShellFocusWithin,
        'flex h-auto min-h-[var(--control-h-md)] flex-wrap items-center gap-1.5 py-1 has-aria-invalid:border-[var(--danger)] has-data-[slot=combobox-chip]:px-1.5',
        className
      )}
      {...props}
    />
  );
}

function ComboboxChip({
  className,
  children,
  showRemove = true,
  removeLabel,
  ...props
}: ComboboxPrimitive.Chip.Props & {
  showRemove?: boolean;
  removeLabel?: string;
}) {
  return (
    <ComboboxPrimitive.Chip
      data-slot="combobox-chip"
      className={cn(
        'flex h-[calc(--spacing(5.5))] w-fit items-center justify-center gap-1 rounded-sm bg-background-2 px-1.5 text-xs font-medium whitespace-nowrap text-foreground has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-50 has-data-[slot=combobox-chip-remove]:pr-0',
        className
      )}
      {...props}
    >
      {children}
      {showRemove && (
        <ComboboxPrimitive.ChipRemove
          render={<Button variant="ghost" size="icon-xs" />}
          className="-ml-1 opacity-50 hover:opacity-100"
          aria-label={removeLabel}
          data-slot="combobox-chip-remove"
        >
          <XIcon className="pointer-events-none" />
        </ComboboxPrimitive.ChipRemove>
      )}
    </ComboboxPrimitive.Chip>
  );
}

function ComboboxChipsInput({ className, ...props }: ComboboxPrimitive.Input.Props) {
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-chip-input"
      className={cn('min-w-16 flex-1 outline-none', className)}
      {...props}
    />
  );
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export {
  Autocomplete,
  Combobox,
  ComboboxBareInput,
  ComboboxInput,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxGroup,
  ComboboxCollection,
  ComboboxEmpty,
  ComboboxChips,
  ComboboxChip,
  ComboboxChipsInput,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
};
