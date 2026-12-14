import { Search, X } from '@/lib/icons'
import * as React from 'react';
import { Input } from '@renderer/lib/ui/input';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { cn } from '@renderer/utils/utils';

type SearchInputProps = Omit<React.ComponentProps<'input'>, 'value' | 'defaultValue'> & {
  value: string;
  defaultValue?: never;
  containerClassName?: string;
};

// The browser's own clear button (a thick blue cross) is hidden; a filled box shows a thin grey one that empties it
// through the input's own change, so the owner's onChange hears it as typing.
const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { className, containerClassName, ...props },
  forwardedRef
) {
  const input = React.useRef<HTMLInputElement | null>(null);
  const ref = (node: HTMLInputElement | null) => {
    input.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };
  const clear = () => {
    const node = input.current;
    if (!node) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, '');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.focus();
  };
  const filled = Boolean(props.value);
  return (
    <div className={cn('relative flex min-w-0 items-center', containerClassName)}>
      <Search className="pointer-events-none absolute left-2.5 size-3.5 shrink-0 text-foreground-muted" />
      <Input className={cn('bg-[var(--em-surface-input)] pl-8 [&::-webkit-search-cancel-button]:hidden', filled && 'pr-7', className)} {...props} ref={ref} />
      {filled ? (
        <button type="button" disabled={props.disabled} className="absolute right-2 grid size-4 place-items-center rounded text-foreground-muted hover:text-foreground"
          aria-label={translateSessionMessage('search.clear')} onClick={clear}>
          <X className="size-3.5" strokeWidth={1.5} aria-hidden />
        </button>
      ) : null}
    </div>
  );
});

export { SearchInput };
