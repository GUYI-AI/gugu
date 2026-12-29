import { useRef, type ComponentProps } from 'react';
import { Button as AskButton } from '@/components/ui/Button';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { Button, type ButtonProps } from './button';
import { BoundShortcut, useCommandAriaShortcut } from './shortcut';

function useConfirmKey(disabled: boolean | undefined) {
  const key = useCommandAriaShortcut('app.confirm');
  const ref = useRef<HTMLButtonElement>(null);
  // The dialog this button confirms owns the key while focus is inside it, so a dialog over another confirms only itself.
  // A form that is not a dialog says so with `data-confirm-scope`.
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => {
      const dialog = ref.current?.closest('[role="dialog"], [data-confirm-scope]');
      return !dialog || (!!element && dialog.contains(element));
    },
    getCommands: () => [{ id: 'app.confirm', enabled: !disabled, execute: () => { ref.current?.click(); } }],
  });
  return { ref, 'aria-keyshortcuts': key };
}

export function ConfirmButton({ disabled, children, ...props }: ButtonProps) {
  return (
    <Button {...useConfirmKey(disabled)} disabled={disabled} {...props}>
      <span className="flex items-center gap-2">
        {children}
        <BoundShortcut commandId="app.confirm" variant="keycaps" />
      </span>
    </Button>
  );
}

/** The same key on the answer of a small dialog (components/ui/Ask). */
export function AskConfirmButton({ disabled, children, ...props }: ComponentProps<typeof AskButton>) {
  return (
    <AskButton {...useConfirmKey(disabled)} disabled={disabled} {...props}>
      {children}
      <BoundShortcut commandId="app.confirm" variant="keycaps" />
    </AskButton>
  );
}
