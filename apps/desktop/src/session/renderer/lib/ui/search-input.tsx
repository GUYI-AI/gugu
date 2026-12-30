import { SearchField } from '@/components/ui/SearchField';
import * as React from 'react';
import { isImeComposing } from '@/lib/ime';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { cn } from '@renderer/utils/utils';

type SearchInputProps = Omit<React.ComponentProps<'input'>, 'value' | 'defaultValue' | 'type'> & {
  type?: 'search' | 'text';
  value: string;
  defaultValue?: never;
  containerClassName?: string;
  icon?: React.ReactNode;
};

// The browser's own clear button (a thick blue cross) is hidden; a filled box shows a thin grey one that empties it
// through the input's own change, so the owner's onChange hears it as typing.
const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { className, containerClassName, type = 'text', ...props },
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
  };
  return (
    <SearchField
      ref={ref}
      type={type}
      className={cn('h-8 bg-[var(--em-surface-input)]', containerClassName)}
      inputClassName={className}
      clearLabel={translateSessionMessage('search.clear')}
      onClear={clear}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        if (isImeComposing(event)) event.stopPropagation();
        else event.currentTarget.blur();
      }}
      {...props}
    />
  );
});

export { SearchInput };
