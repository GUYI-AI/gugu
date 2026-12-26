import { ChevronDown } from '@/lib/icons'
import { Unknown } from '@/components/ui/Unknown';
import { type SelectionState } from '@renderer/features/sessions/diff-view/stores/changes-view-store';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { cn } from '@renderer/utils/utils';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

interface SectionHeaderProps {
  /** null = not known yet. */
  label: string | null;
  /** null = not known yet; left out = nothing to count. */
  count?: number | null;
  /** Stands before the label in place of the count. */
  lead?: React.ReactNode;
  selectionState?: SelectionState;
  onToggleAll?: () => void;
  actions?: React.ReactNode;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

export function SectionHeader({
  label,
  count,
  lead,
  selectionState,
  onToggleAll,
  actions,
  collapsed,
  onToggleCollapsed,
}: SectionHeaderProps) {
  const { translate } = useSessionMessages();
  const showCheckbox = selectionState !== undefined && onToggleAll !== undefined;
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 px-4">
      <button onClick={onToggleCollapsed} aria-expanded={!collapsed} className="group/header flex h-full min-w-0 flex-1 items-center text-left">
        <span className="flex min-w-0 items-center gap-2 text-sm text-foreground-muted">
          {lead}
          <span className="truncate">{label ?? <Unknown className="w-24" />}</span>{' '}
          {!lead && count !== undefined && (
            <span className="shrink-0 text-xs text-foreground-passive tabular-nums">
              {count ?? <Unknown className="w-3" />}
            </span>
          )}{' '}
          <span className="-ml-1 shrink-0 text-foreground-muted group-hover/header:text-foreground">
            <ChevronDown
              className={cn(
                'size-4 transition-transform duration-[var(--dur-fast,120ms)] ease-in-out',
                collapsed ? '-rotate-90' : 'rotate-0'
              )}
            />
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1.5">
        {actions}
        {/* Nothing listed: nothing to pick. */}
        {showCheckbox && label !== null && count !== 0 && (
          <Checkbox
            checked={selectionState === 'all'}
            indeterminate={selectionState === 'partial'}
            onCheckedChange={onToggleAll}
            aria-label={translate('changes.selectAll', { label: label.toLowerCase() })}
          />
        )}
      </div>
    </div>
  );
}
