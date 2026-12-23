import { Input as InputPrimitive } from '@base-ui/react/input'
import { Search, X } from '@/lib/icons'
import { useCallback, useRef, type ReactNode, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { Button } from './Button'
import { controlTransition } from './variants'

type ClearAction =
  | { clearLabel: string; onClear: () => void }
  | { clearLabel?: never; onClear?: never }

type SearchFieldProps = Omit<InputPrimitive.Props, 'className' | 'type'> &
  ClearAction & {
    /** 导航列(通讯录左栏)里的框:与列里的行同形 —— 胶囊、无常驻边框、浅底;聚焦时边框照常出现。 */
    variant?: 'nav'
    type?: 'search' | 'text' | 'email'
    /** The glyph at the start, when the box takes something other than a search (an address to invite). */
    icon?: ReactNode
    inputClassName?: string
    className?: string
    ref?: Ref<HTMLInputElement>
  }

/** Search input chrome shared by the main renderer's product surfaces. */
export function SearchField({
  className,
  clearLabel,
  disabled,
  icon,
  inputClassName,
  onClear,
  placeholder,
  ref,
  type = 'search',
  value,
  variant,
  ...props
}: SearchFieldProps) {
  const hasClearAction = onClear && typeof value === 'string' && value.length > 0
  const input = useRef<HTMLInputElement | null>(null)
  const setInput = useCallback((node: HTMLInputElement | null) => {
    input.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }, [ref])
  // Clearing keeps typing in the box: the press never takes focus (a phone keeps its keyboard up), and a box that was
  // not focused is focused once it is empty.
  const clear = () => {
    onClear?.()
    input.current?.focus()
  }

  return (
    <div
      data-slot="search-field"
      data-disabled={disabled || undefined}
      className={cn(
        'group/search-field window-no-drag-region box-border flex h-9 w-full min-w-0 items-center gap-2',
        'rounded-[var(--radius-control)] border border-[var(--border-color)] bg-[var(--input-bg)] px-2.5',
        'text-[var(--faint-fg)]',
        controlTransition,
        'hover:border-[var(--border-strong)] focus-within:border-[var(--border-strong)]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-[0.58] data-[disabled]:hover:border-[var(--border-color)]',
        'max-[719px]:h-11',
        variant === 'nav' && 'rounded-[var(--radius-capsule)] border-transparent bg-[var(--hover)] hover:border-transparent focus-within:border-[var(--border-strong)]',
        className,
      )}
    >
      {icon ?? <Search aria-hidden="true" className="size-[15px] shrink-0" strokeWidth={1.5} />}
      <InputPrimitive
        {...props}
        ref={setInput}
        type={type}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={props['aria-label'] ?? (typeof placeholder === 'string' ? placeholder : undefined)}
        data-slot="search-field-input"
        className={cn(
          'h-full min-w-0 flex-1 border-0 bg-transparent p-0 font-[inherit]',
          'text-[length:var(--font-body)] text-[var(--fg)] outline-none',
          'placeholder:text-[var(--muted-fg)]',
          'disabled:cursor-not-allowed [&::-webkit-search-cancel-button]:hidden',
          inputClassName,
        )}
      />
      {hasClearAction ? (
        <Button
          disabled={disabled}
          aria-label={clearLabel}
          title={clearLabel}
          variant="ghost"
          size="icon"
          className="-my-px -mr-2 shrink-0"
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
        >
          <X aria-hidden="true" className="size-3.5" />
        </Button>
      ) : null}
    </div>
  )
}
