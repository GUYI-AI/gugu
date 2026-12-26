import * as React from 'react';
import { controlShell, controlShellFocus } from '@/components/ui/variants';
import { cn } from '@renderer/utils/utils';

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        controlShell, controlShellFocus, 'flex field-sizing-content h-auto min-h-16 w-full py-1.5 max-[719px]:bg-transparent max-[719px]:py-2',
        className
      )}
      {...props}
    />
  );
}

export { Textarea };
