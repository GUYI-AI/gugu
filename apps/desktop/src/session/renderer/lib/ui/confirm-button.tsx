import { useRef } from 'react';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { Button, type ButtonProps } from './button';
import { BoundShortcut, useCommandAriaShortcut } from './shortcut';

export function ConfirmButton({ disabled, children, ...props }: ButtonProps) {
  const key = useCommandAriaShortcut('app.confirm');
  const ref = useRef<HTMLButtonElement>(null);
  // The dialog this button confirms owns the key while focus is inside it, so a dialog over another confirms only itself.
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => {
      const dialog = ref.current?.closest('[role="dialog"]');
      return !dialog || (!!element && dialog.contains(element));
    },
    getCommands: () => [{ id: 'app.confirm', enabled: !disabled, execute: () => { ref.current?.click(); } }],
  });

  return (
    <Button ref={ref} aria-keyshortcuts={key} disabled={disabled} {...props}>
      <span className="flex items-center gap-2">
        {children}
        <BoundShortcut commandId="app.confirm" variant="keycaps" />
      </span>
    </Button>
  );
}
