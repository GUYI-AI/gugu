import { Input as InputPrimitive } from '@base-ui/react/input';
import { isImeComposing } from '@/lib/ime';
import * as React from 'react';
import { controlShell, controlShellFocus } from '@/components/ui/variants';
import { cn } from '@renderer/utils/utils';

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(function Input(
  { className, type, ...props },
  ref
) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      ref={ref}
      className={cn(
        controlShell, controlShellFocus, 'w-full min-w-0 max-[719px]:bg-transparent [color-scheme:light] dark:[color-scheme:dark]',
        className
      )}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (isImeComposing(e)) e.stopPropagation();
        else e.currentTarget.blur();
      }}
      {...props}
    />
  );
});

export { Input };
