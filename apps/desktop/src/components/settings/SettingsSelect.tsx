import type { ComponentProps as ReactComponentProps } from 'react'
import { Select as SelectPrimitive } from '@base-ui/react/select'
import { OpenLayer, useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { useMobileShell } from '@/hooks/useMobileShell'
import { menuRowClassName, menuSurfaceClassName, useMenuLayerStyle } from '@/components/ui/Menu'
import { cn } from '@/lib/cn'
import { useProbedRef } from '@/lib/overlayOcclusion'
import { CheckIcon, ChevronDown, ChevronUpIcon } from '@/lib/icons'
import './settings.css'

/** The system's own picker, drawn as a settings row's control: the phone and group settings use it. */
export function NativeSelect(props: Omit<ReactComponentProps<'select'>, 'className'>) {
  return (
    <span className="gg-settings-select-wrap">
      <select {...props} className="gg-settings-select" />
      <ChevronDown size={16} className="gg-settings-select-icon" aria-hidden />
    </span>
  )
}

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
        "flex w-fit items-center justify-between gap-[6px] whitespace-nowrap rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--card)] px-[10px] text-[length:var(--font-body)] text-[var(--fg)] disabled:opacity-50 data-placeholder:text-[var(--text-secondary)] data-[size=default]:h-8 data-[size=sm]:h-7 *:data-[slot=select-value]:line-clamp-1 [&_svg]:pointer-events-none [&_svg]:shrink-0",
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
            menuSurfaceClassName, 'relative isolate w-(--anchor-width) min-w-36 p-1 data-[align-trigger=true]:transition-none',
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

/** One choice of a few, as a settings row's control: the app's select above with its options given as data; the phone keeps
 *  the system picker. */
export function SettingsSelect<Value extends string>({ value, options, onChange, ...control }: {
  value: Value
  options: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
} & Pick<ReactComponentProps<'select'>, 'id' | 'disabled' | 'aria-label' | 'aria-describedby'> & { 'data-testid'?: string }) {
  if (useMobileShell()) {
    return <NativeSelect {...control} value={value} onChange={(event) => onChange(event.target.value as Value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </NativeSelect>
  }
  return (
    <Select value={value} items={options} onValueChange={(next) => { if (next !== null) onChange(next) }}>
      <SelectTrigger {...control} className="max-w-full"><SelectValue /></SelectTrigger>
      {/* As wide as the longest option, so no option is cut. */}
      <SelectContent align="end" className="w-max min-w-[max(var(--anchor-width),9rem)] max-w-(--available-width)">
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}
