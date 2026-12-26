import type { ComponentProps as ReactComponentProps } from 'react'
import { Select as SelectPrimitive } from '@base-ui/react/select'
import { OpenLayer, useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { selectTriggerClassName } from '@/components/ui/variants'
import { menuRowClassName, menuSurfaceClassName, useMenuLayerStyle } from '@/components/ui/Menu'
import { cn } from '@/lib/cn'
import { useProbedRef } from '@/lib/overlayOcclusion'
import { CheckIcon, ChevronDown, ChevronUpIcon } from '@/lib/icons'

export const Select = SelectPrimitive.Root;

export function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn('flex flex-1 text-left', className)}
      {...props}
    />
  );
}

export function SelectTrigger({
  className,
  size = 'default',
  showChevron = true,
  children,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: 'sm' | 'default';
  showChevron?: boolean;
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        selectTriggerClassName, 'data-[size=sm]:h-[var(--control-h-sm)] *:data-[slot=select-value]:line-clamp-1',
        className
      )}
      {...props}
    >
      {children}
      {showChevron && (
        <SelectPrimitive.Icon
          render={<ChevronDown className="pointer-events-none size-4 text-foreground-muted" />}
        />
      )}
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  side = 'bottom',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  alignItemWithTrigger = true,
  ref,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset' | 'alignItemWithTrigger'
  >) {
  return (
    <SelectPrimitive.Portal container={useUiPortalContainer()}>
      <SelectPrimitive.Positioner
        style={useMenuLayerStyle()}
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        className="isolate z-[var(--z-menu)]"
      >
        <OpenLayer />
        <SelectPrimitive.Popup
          ref={useProbedRef('session-select', ref)}
          data-slot="select-content"
          data-align-trigger={alignItemWithTrigger}
          className={cn(
            menuSurfaceClassName, 'relative isolate w-max min-w-[max(var(--anchor-width),9rem)] max-w-(--available-width) p-1 data-[align-trigger=true]:transition-none',
            className
          )}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({ className, children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        menuRowClassName, 'data-[selected]:bg-[var(--selected)]',
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none ml-auto flex size-4 shrink-0 items-center justify-center" />
        }
      >
        <CheckIcon className="pointer-events-none" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectScrollUpButton({
  className,
  ...props
}: ReactComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        "top-0 z-10 flex w-full cursor-default items-center justify-center bg-[var(--popover)] py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronUpIcon />
    </SelectPrimitive.ScrollUpArrow>
  );
}

function SelectScrollDownButton({
  className,
  ...props
}: ReactComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        "bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-[var(--popover)] py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronDown />
    </SelectPrimitive.ScrollDownArrow>
  );
}

/** One choice of a few, as a settings row's control: the select above with its options given as data. */
export function SettingsSelect<Value extends string>({ value, options, onChange, ...trigger }: {
  value: Value
  options: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
} & Omit<SelectPrimitive.Trigger.Props, 'value' | 'onChange' | 'children' | 'className'>) {
  return (
    <Select value={value} items={options} onValueChange={(next) => { if (next !== null) onChange(next) }}>
      <SelectTrigger {...trigger} className="max-w-full max-[719px]:h-[var(--control-h-touch)]"><SelectValue /></SelectTrigger>
      <SelectContent align="end">
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}
