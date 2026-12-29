import { messageForUser } from '@/lib/userFacingError';
import { AlertTriangle, Clock, Pencil, X } from '@/lib/icons';
import { useState } from 'react';
import {
  formatScheduleWhen,
  scheduleMissText,
  scheduleRuleText,
} from '@renderer/features/automations/session-schedule-format';
import { sessionSchedules } from '@renderer/features/automations/automation-replicas';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { refreshFailure, type Reading } from '@/lib/replica';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpcOn } from '@renderer/lib/ipc';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { cn } from '@renderer/utils/utils';
import {
  scheduleAttention,
  schedulePending,
  type SessionSchedule,
} from '@shared/core/automations/session-schedule';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { SessionScheduleTimeEditor } from './session-schedule-time-editor';
import type { TriggerConfig } from '@shared/core/automations/config';

/** Taken by the chip or the failure; free while not known (most tasks have none: ❌ a placeholder that gives way). */
export function scheduleSlotShown(reading: Reading<readonly SessionSchedule[]>): boolean {
  return refreshFailure(reading) !== null || (reading.state === 'value' && reading.value.length > 0);
}

/** The chip; a read that failed (none read, or a re-read over the chip drawn) said beside it with a retry. */
export function SessionScheduleSlot({ machine, reading }: { machine: string | null; reading: Reading<readonly SessionSchedule[]> }) {
  const failed = <RefreshFailed reading={reading} />;
  return reading.state === 'value' ? <><SessionScheduleChip machine={machine} schedules={reading.value} />{failed}</> : failed;
}

/** #7221 Keep the nearest schedule and the popover in the fixed composer or terminal tray.
 * In output it would scroll away; a new row would push the terminal up (owner 10-19). */
function SessionScheduleChip({ machine, schedules }: { machine: string | null; schedules: readonly SessionSchedule[] }) {
  const { locale, translate } = useSessionMessages();
  const [open, setOpen] = useState(false);

  const head = schedules[0];
  if (!head) return null;

  const anyAttention = schedules.some((schedule) => scheduleAttention(schedule) !== null);
  const headWhen = pendingWhen(schedulePending(head), head.nextRunAt, locale, translate);
  const headAttention = scheduleAttention(head);
  const headText = headWhen || !headAttention ? head.title
    : translate(headAttention === 'failed' ? 'sessionSchedule.badgeFailed' : 'sessionSchedule.badgeMissed', { title: head.title });
  const more = schedules.length - 1;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(sessionComposerTrayTriggerClassName, 'max-w-full overflow-hidden text-xs text-[var(--em-foreground-muted)]')}
        title={headWhen ? `${headWhen}: ${headText}` : headText}
        data-testid="session-schedule-chip"
        data-attention={anyAttention || undefined}
      >
        {anyAttention ? (
          <AlertTriangle className="size-3 shrink-0 text-[var(--warn-fg)]" />
        ) : (
          <Clock className="size-3 shrink-0" />
        )}
        {headWhen ? (
          <>
            <span className="shrink-0 tabular-nums">{headWhen}</span>
            <span aria-hidden> </span>
          </>
        ) : null}
        <span className="min-w-0 truncate text-[var(--em-foreground)]">{headText}</span>
        {more > 0 ? (
          <span className="shrink-0 tabular-nums">{translate('sessionSchedule.more', { count: more })}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" menu className="w-96 min-w-0 max-w-96" data-testid="session-schedule-list">
        <div className="px-2 pt-1 pb-2 text-xs text-foreground-muted">
          {translate('sessionSchedule.listTitle', { count: schedules.length })}
        </div>
        {schedules.map((schedule) => (
          <ScheduleItem key={schedule.id} schedule={schedule} machine={machine} />
        ))}
        <ViewAllLink onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function ViewAllLink({ onNavigate }: { onNavigate: () => void }) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  return (
    <button
      type="button"
      className="mt-1 rounded-md border-t border-border px-2 pt-2 pb-1 text-left text-xs text-foreground-muted hover:text-foreground"
      onClick={() => {
        onNavigate();
        navigate('automations');
      }}
    >
      {translate('sessionSchedule.viewAll')} ›
    </button>
  );
}

/** 弹层里的一条:几点回来 · 标题,重复的规则,没送到的原因;动作只有真能做的那几个。 */
function ScheduleItem({ schedule, machine }: { schedule: SessionSchedule; machine: string | null }) {
  const messages = useSessionMessages();
  const { locale, translate } = messages;
  const controls = useScheduleItemActions(schedule, machine, translate);
  const { confirming, setConfirming, editing, setEditing, busy, act } = controls;
  const pending = schedulePending(schedule);
  const attention = scheduleAttention(schedule);
  const when = pendingWhen(pending, schedule.nextRunAt, locale, translate);

  return (
    <div
      className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-2 rounded-md p-2 hover:bg-row-hover"
      data-session-schedule-item={schedule.id}
      data-attention={attention ?? undefined}
    >
      {attention ? (
        <AlertTriangle className="mt-1 size-3.5 text-[var(--warn-fg)]" />
      ) : (
        <Clock className="mt-1 size-3.5 text-foreground-muted" />
      )}
      <div className="min-w-0">
        {renderScheduleItemDetails(schedule, when, attention, messages)}
        {editing ? (
          <SessionScheduleTimeEditor
            schedule={schedule}
            busy={busy}
            onSave={(trigger) => void act('reschedule', trigger)}
            onDiscard={() => setEditing(false)}
          />
        ) : null}
        {confirming ? (
          <div className="mt-2 flex items-center gap-2 text-xs text-foreground-muted" data-testid="session-schedule-cancel-confirm">
            <span>{translate('sessionSchedule.cancelConfirm')}</span>
            <button
              type="button"
              disabled={busy}
              className="rounded-md px-2 py-1 text-foreground-destructive hover:bg-row-hover"
              onClick={() => void act('cancel')}
            >
              {translate('sessionSchedule.cancel')}
            </button>
            <button type="button" className="rounded-md px-2 py-1 hover:bg-row-hover" onClick={() => setConfirming(false)}>
              {translate('sessionSchedule.keep')}
            </button>
          </div>
        ) : null}
      </div>
      {renderScheduleItemActions(pending, attention, controls, translate)}
    </div>
  );
}

type ScheduleTranslate = ReturnType<typeof useSessionMessages>['translate'];
type ScheduleItemAction = ['reschedule', TriggerConfig] | ['cancel' | 'dismiss' | 'run'];

function pendingWhen(pending: boolean, at: SessionSchedule['nextRunAt'], locale: string, translate: ScheduleTranslate) {
  return pending && at != null ? formatScheduleWhen(at, locale, translate) : null;
}

function useScheduleItemActions(schedule: SessionSchedule, machine: string | null, translate: ScheduleTranslate) {
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  async function act(...[kind, trigger]: ScheduleItemAction) {
    setBusy(true);
    try {
      const api = rpcOn(machine).automations;
      if (kind === 'reschedule') {
        // The automation records the time change for the next agent run.
        // Owner 10-19 A/B: this panel changes the time only; persist the notice for the agent's next run.
        await api.updateAutomationSettings(schedule.id, { triggerConfig: trigger });
        setEditing(false);
      } else if (kind === 'run') {
        await api.runAutomation(schedule.id);
      } else {
        await api.deleteAutomation(schedule.id);
        if (kind === 'cancel') toast({ title: translate('sessionSchedule.cancelled', { title: schedule.title }) });
      }
      void sessionSchedules.refresh(machine);
    } catch (error) {
      log.error('session schedule action failed', { kind, scheduleId: schedule.id, error: String(error) });
      const code = error instanceof Error ? error.message : '';
      toast({
        title: translate(
          code.includes('schedule_too_soon')
            ? 'sessionSchedule.tooSoon'
            : code.includes('cron_invalid') || code.includes('schedule_never_fires')
              ? 'sessionSchedule.ruleInvalid'
              : 'sessionSchedule.actionFailed'
        ), description: messageForUser(error),
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }
  return { busy, editing, setEditing, confirming, setConfirming, act };
}

function renderScheduleItemDetails(schedule: SessionSchedule, when: string | null, attention: ReturnType<typeof scheduleAttention>,
  { locale, translate }: ReturnType<typeof useSessionMessages>) {
  const rule = scheduleRuleText(schedule.trigger, locale, translate);
  const last = schedule.lastRun;
  const lastWhen = last?.at != null ? formatScheduleWhen(last.at, locale, translate) : null;
  return (
    <>
      <div className="truncate text-sm text-foreground">
        {when ? <span className="tabular-nums">{when}  </span> : null}
        {schedule.title}
      </div>
      {attention && lastWhen ? (
        <div className="text-xs text-[var(--warn-fg)]">{scheduleMissText(attention, last?.error?.code, lastWhen, translate)}
          {/* The run's own error, as raised, after when it failed. */}
          {attention === 'failed' && last?.error?.message ? <span className="select-text break-words text-[var(--text-secondary)]"> {last.error.message}</span> : null}</div>
      ) : null}
      {rule ? (
        <div className="text-xs text-foreground-muted">
          {rule}
          {!attention && last?.status === 'done' && lastWhen
            ? ` ${translate('sessionSchedule.lastDelivered', { when: lastWhen })}`
            : null}
        </div>
      ) : null}
      {schedule.prompt ? <div className="truncate text-xs text-foreground-passive">{schedule.prompt}</div> : null}
    </>
  );
}

function renderScheduleItemActions(pending: boolean, attention: ReturnType<typeof scheduleAttention>,
  { busy, confirming, editing, setConfirming, setEditing, act }: ReturnType<typeof useScheduleItemActions>, translate: ScheduleTranslate) {
  const buttonText = (text: string, onClick: () => void) => <button type="button" disabled={busy}
    className="h-6 rounded-md px-2 text-xs text-foreground-muted hover:bg-row-hover hover:text-foreground" onClick={onClick}>{text}</button>;
  const buttonIcon = (kind: 'edit' | 'cancel', disabled: boolean, Icon: typeof Pencil, onClick: () => void) => {
    const label = translate(`sessionSchedule.${kind}`);
    return <button type="button" disabled={disabled} aria-label={label} title={label} data-testid={`session-schedule-${kind}`}
      className="flex size-6 items-center justify-center rounded-md text-foreground-muted hover:bg-row-hover hover:text-foreground" onClick={onClick}>
      <Icon className="size-3.5" />
    </button>;
  };
  return <div className="flex items-center gap-1">
    {attention && buttonText(translate(attention === 'missed' ? 'sessionSchedule.catchUp' : 'sessionSchedule.retry'), () => void act('run'))}
    {pending && buttonIcon('edit', busy || editing || confirming, Pencil, () => setEditing(true))}
    {/* A missed one-off will not fire again, so it can be dismissed without confirmation. */}
    {attention && !pending ? buttonText(translate('sessionSchedule.dismiss'), () => void act('dismiss'))
      : buttonIcon('cancel', busy || confirming, X, () => setConfirming(true))}
  </div>;
}
