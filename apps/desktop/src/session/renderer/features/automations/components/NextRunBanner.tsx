import { Clock } from '@/lib/icons'
import { ReadingSlot } from '@/components/ui/ReadingSlot';
import { AbsoluteTime } from '@renderer/lib/ui/absolute-time';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useScheduledAutomationRun } from '../use-automations';

interface NextRunBannerProps {
  automationId: string;
}

export function NextRunBanner({ automationId }: NextRunBannerProps) {
  const { translate } = useSessionMessages();
  const next = useScheduledAutomationRun(automationId);
  return (
    <ReadingSlot reading={next} placeholder="h-5 w-48" kind="item">
      {(run) => run?.scheduledAt ? (
        <div className="flex items-center gap-2 text-foreground-muted">
          {/* As wide as the agent's picture on the next line, so both lines' words start together. */}
          <Clock className="size-4 shrink-0" aria-hidden />
          {translate('automations.nextRunScheduled')} <AbsoluteTime value={run.scheduledAt} />
        </div>
      ) : null}
    </ReadingSlot>
  );
}
