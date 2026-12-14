import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import { cn } from '@renderer/utils/utils';

interface EmptyStateProps {
  label: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ label, description, icon, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col items-center justify-center bg-background p-8',
        className
      )}
    >
      <div className="max-w-xs">
        <PaneEmptyState captionAs="h2" caption={label} hint={description} icon={icon} action={action} />
      </div>
    </div>
  );
}
