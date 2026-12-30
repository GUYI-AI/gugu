import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { CheckCircle2, Clock, MinusCircle, XCircle } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import type { AutomationRun, AutomationRunStatus } from '@shared/core/automations/automation-run';

interface RunStatusBadgeProps {
  status: AutomationRun['status'] | null;
  /** #7221 agent 给自己排的那一类:不建任务,把交代送回它的会话 —— 成了是「已送达」。 */
  delivery?: boolean;
}

// Every badge ends on the row's edge: a filled one with its fill, the others with their words.
const PLAIN = '-mr-2 text-foreground-muted';
const BASE = 'flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-xs';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

const PROGRESS_LABEL_KEYS: Partial<Record<AutomationRunStatus, Parameters<Translate>[0]>> = {
  creating_session: 'automations.statusCreatingTask',
  launching_session: 'automations.statusLaunchingTask',
  starting_agent: 'automations.statusStartingAgent',
};

export function RunStatusBadge({ status, delivery = false }: RunStatusBadgeProps) {
  const { translate } = useSessionMessages();
  if (!status || status === 'scheduled') return null;

  if (status === 'done') {
    return (
      <span className={cn(BASE, PLAIN)}>
        <CheckCircle2 className="size-3" />
        {translate(delivery ? 'automations.statusDelivered' : 'automations.taskCreated')}
      </span>
    );
  }

  if (status === 'failed') {
    return (
      <span className={cn(BASE, 'bg-background-destructive text-foreground-destructive')}>
        <XCircle className="size-3" />
        {translate('automations.statusFailed')}
      </span>
    );
  }

  if (status === 'queued') {
    return (
      <span className={cn(BASE, PLAIN)}>
        <Clock className="size-3" />
        {translate('automations.statusQueued')}
      </span>
    );
  }

  if (status === 'skipped') {
    return (
      <span className={cn(BASE, PLAIN)}>
        <MinusCircle className="size-3" />
        {translate('automations.statusSkipped')}
      </span>
    );
  }

  const progressLabelKey =
    delivery && status === 'creating_session' ? 'automations.statusDelivering' : PROGRESS_LABEL_KEYS[status];
  if (!progressLabelKey) return null;

  return (
    <span className={cn(BASE, 'bg-background-info text-foreground-info')}>
      <LoadingIndicator size="inline" />
      {translate(progressLabelKey)}
    </span>
  );
}
