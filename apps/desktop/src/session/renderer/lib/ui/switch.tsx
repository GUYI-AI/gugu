import type { ComponentProps } from 'react';
import { Switch as ShellSwitch } from '@/components/ui/Switch';

// Existing app rows still pass a size hint. Track and hit area both follow the shell.
type SwitchProps = ComponentProps<typeof ShellSwitch> & { defaultChecked?: never; size?: 'sm' | 'default' };

export function Switch({ size = 'default', ...props }: SwitchProps) {
  return (
    <ShellSwitch
      data-size={size}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey || event.altKey) && (event.key === 'Enter' || event.key === ' ')) {
          event.preventBaseUIHandler?.();
          event.preventDefault();
        }
      }}
      {...props}
    />
  );
}
