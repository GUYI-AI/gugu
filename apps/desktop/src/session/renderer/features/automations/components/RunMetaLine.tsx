import { AbsoluteTime } from '@renderer/lib/ui/absolute-time';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type {
  AutomationRun,
  AutomationRunStatus,
  AutomationRunTriggerKind,
} from '@shared/core/automations/automation-run';
import { cn } from '@renderer/utils/utils';
import { formatRunError, formatRunTriggerKindLabel } from '../automation-run-format';
import { RunStatusBadge } from './RunStatusBadge';

interface RunMetaLineProps {
  displayTime: number | null;
  triggerKind: AutomationRunTriggerKind | null;
  runStatus: AutomationRunStatus | null;
  error: AutomationRun['error'];
  delivery?: boolean;
}

export function RunMetaLine({ displayTime, triggerKind, runStatus, error, delivery }: RunMetaLineProps) {
  const { translate } = useSessionMessages();
  // Why a run failed or was skipped is what the row is opened for: said on it, not in a tooltip.
  const why = error && (runStatus === 'failed' || runStatus === 'skipped') ? formatRunError(translate, error) : null;
  const triggerLabel = triggerKind ? formatRunTriggerKindLabel(translate, triggerKind) : null;

  return (
    <>
    <div className="flex min-h-5 min-w-0 items-center gap-2 text-xs text-foreground-muted">
      <span className="flex-1">
        {displayTime ? (
          <div className="flex items-center gap-2">
            <AbsoluteTime className={cn('tabular-nums', delivery ? 'text-sm text-foreground' : 'text-tiny text-foreground-muted')} value={displayTime} />
            {triggerLabel && (
              <span className="shrink-0 text-tiny text-foreground-passive">{triggerLabel}</span>
            )}
          </div>
        ) : (
          <span>—</span>
        )}
      </span>
      <RunStatusBadge status={runStatus} delivery={delivery} />
    </div>
    {why && <p title={why} className="mt-1 line-clamp-2 break-words text-xs text-foreground-muted">{why}</p>}
    </>
  );
}
