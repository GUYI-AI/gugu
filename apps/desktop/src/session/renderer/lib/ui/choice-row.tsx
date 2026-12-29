import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@renderer/utils/utils';

/** One of a dialog's few ways to go on: a click takes it. */
export function ChoiceRow({ icon, title, description, end, error, className, ...props }: Omit<ComponentProps<'button'>, 'title'> & {
  icon?: ReactNode;
  title: string;
  description?: string;
  end?: ReactNode;
  error?: string;
}) {
  return (
    <div data-slot="choice" className="shrink-0 overflow-hidden rounded-lg border border-border">
      <button
        type="button"
        className={cn(
          'flex min-h-11 w-full items-center gap-3 rounded-[inherit] px-3 py-2.5 text-left transition-colors focus-visible:-outline-offset-2 hover:bg-row-hover active:bg-row-press disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent',
          className
        )}
        {...props}
      >
        {icon}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium text-foreground">{title}</span>
          {description ? <span data-slot="field-description" className="text-xs text-foreground-muted">{description}</span> : null}
        </span>
        {end}
      </button>
      {error ? <p role="alert" className="px-3 pb-2.5 text-xs text-foreground-destructive">{error}</p> : null}
    </div>
  );
}
