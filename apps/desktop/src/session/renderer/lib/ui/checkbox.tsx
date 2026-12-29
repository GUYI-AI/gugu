import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { CheckIcon, Minus } from '@/lib/icons'
import { cn } from '@renderer/utils/utils';

/** Indeterminate (some of what it stands for is on) is a dash on the checked fill, as the session history's checkbox draws it. */
function Checkbox({ className, indeterminate, ...props }: CheckboxPrimitive.Root.Props & {
  checked: boolean;
  defaultChecked?: never;
}) {
  const Mark = indeterminate ? Minus : CheckIcon;
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      indeterminate={indeterminate}
      className={cn(
        'peer relative flex size-4 shrink-0 items-center justify-center rounded-full border border-border-1 after:absolute after:-inset-x-3 after:-inset-y-2 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-border-destructive aria-invalid:aria-checked:border-background-neutral data-checked:border-background-neutral data-checked:bg-background-neutral data-checked:text-foreground-neutral data-indeterminate:border-background-neutral data-indeterminate:bg-background-neutral data-indeterminate:text-foreground-neutral',
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3"
      >
        <Mark absoluteStrokeWidth strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
