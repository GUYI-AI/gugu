import { type ReactNode } from 'react';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

interface ActionCardProps {
  selectedCount: number;
  selectionActions: ReactNode;
  generalActions: ReactNode;
}

export function ActionCard({ selectedCount, selectionActions, generalActions }: ActionCardProps) {
  const { translate } = useSessionMessages();
  const hasSelection = selectedCount > 0;
  return (
    // One line of the page, on its two edges: no box (design.md: prefer a change of density over a box).
    <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-4">
      <span className="min-w-0 truncate text-xs text-foreground-muted">
        {hasSelection
          ? translate('changes.selectedFiles', { count: selectedCount })
          : translate('changes.allFiles')}
      </span>
      <div className="flex items-center gap-1.5">
        {hasSelection ? selectionActions : generalActions}
      </div>
    </div>
  );
}
