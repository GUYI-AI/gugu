import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { formatDate } from '@/i18n/format';
import { Input } from '@renderer/lib/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/settings/SettingsSelect';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import {
  changePeriod,
  DEFAULT_CRON_STATE,
  ordinal,
  parseCron,
  PERIOD_ORDER,
  toCron,
} from './cron-utils';
import type { CronPeriod, CronState } from './types';

interface CronPickerProps {
  value: string;
  onChange: (cron: string) => void;
  className?: string;
}

function useCronState(value: string): { state: CronState; parseError: boolean } {
  return useMemo(() => {
    const parsed = parseCron(value);
    if (parsed) return { state: parsed, parseError: false };
    return { state: DEFAULT_CRON_STATE, parseError: true };
  }, [value]);
}

function formatTwoDigit(value: number) {
  return value.toString().padStart(2, '0');
}

/** Wraps a value by `delta` within the inclusive range [min, max]. */
function wrapValue(value: number, delta: number, min: number, max: number) {
  const range = max - min + 1;
  return ((value - min + delta + range) % range) + min;
}

function sanitizeTimeSegmentDraft(raw: string, max: number) {
  const digits = raw.replace(/\D/g, '').slice(0, 2);
  if (!digits) return '';
  const parsed = parseInt(digits, 10);
  if (Number.isNaN(parsed)) return '';
  return String(Math.min(max, parsed));
}

/** Small inline <Select> styled to blend into the sentence. */
function InlineSelect({
  value,
  onValueChange,
  children,
  className,
  renderValue,
}: {
  value: string;
  onValueChange: (v: string) => void;
  children: React.ReactNode;
  className?: string;
  /** Map the raw value to a display label. Required when value !== display text. */
  renderValue?: (v: string) => string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v !== null) onValueChange(v);
      }}
    >
      <SelectTrigger
        size="sm"
        className={cn(
          'h-7 border-border/60 bg-background-2/20 px-2 text-sm font-medium hover:bg-background-2/40',
          className
        )}
      >
        {renderValue ? <SelectValue>{renderValue}</SelectValue> : <SelectValue />}
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} side="bottom" align="start">
        {children}
      </SelectContent>
    </Select>
  );
}

/**
 * A single editable time segment (hour or minute). Type a number, or adjust with
 * ArrowUp/ArrowDown and the mouse wheel (the wheel only adjusts while focused, so it
 * never hijacks page scroll). Arrow/wheel wrap within [min, max]; typed values clamp.
 */
function TimeSegment({
  value,
  min,
  max,
  ariaLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stateRef = useRef({ value, min, max, onChange });
  stateRef.current = { value, min, max, onChange };

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;

    function handleWheel(event: WheelEvent) {
      if (document.activeElement !== input) return;
      event.preventDefault();
      const { value, min, max, onChange } = stateRef.current;
      onChange(wrapValue(value, event.deltaY < 0 ? 1 : -1, min, max));
    }

    // Non-passive so preventDefault works; React's onWheel is passive.
    input.addEventListener('wheel', handleWheel, { passive: false });
    return () => input.removeEventListener('wheel', handleWheel);
     
  }, []);

  function commit(raw: string | null) {
    setDraft(null);
    if (!raw) return;
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) return;
    onChange(Math.max(min, Math.min(max, parsed)));
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setDraft(null);
      onChange(wrapValue(value, 1, min, max));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setDraft(null);
      onChange(wrapValue(value, -1, min, max));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commit(draft);
      inputRef.current?.blur();
    }
  }

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="numeric"
      aria-label={ariaLabel}
      value={draft ?? formatTwoDigit(value)}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(sanitizeTimeSegmentDraft(event.target.value, max))}
      onKeyDown={handleKeyDown}
      onBlur={() => commit(draft)}
      className="w-[2ch] rounded-sm bg-transparent text-center leading-none tabular-nums outline-none focus:bg-row-hover"
    />
  );
}

function TimePicker({
  hour,
  minute,
  onChange,
}: {
  hour: number;
  minute: number;
  onChange: (next: { hour: number; minute: number }) => void;
}) {
  const { translate } = useSessionMessages();
  return (
    <div className="inline-flex h-7 items-center gap-0.5 rounded-md border border-border/60 px-1.5 text-sm leading-none font-medium text-foreground tabular-nums transition-colors focus-within:border-border-primary">
      <TimeSegment
        value={hour}
        min={0}
        max={23}
        ariaLabel={translate('automations.cronPeriod.hour')}
        onChange={(nextHour) => onChange({ hour: nextHour, minute })}
      />
      <span className="text-foreground-passive">:</span>
      <TimeSegment
        value={minute}
        min={0}
        max={59}
        ariaLabel={translate('automations.cronPeriod.minute')}
        onChange={(nextMinute) => onChange({ hour, minute: nextMinute })}
      />
    </div>
  );
}
/** Thin text label between selectors. */
function Label({ children }: { children: string }) {
  return children ? <span className="text-sm text-foreground-passive">{children}</span> : null;
}

export function CronPicker({ value, onChange, className }: CronPickerProps) {
  const { locale, translate } = useSessionMessages();
  const { state, parseError } = useCronState(value);
  const { monthLabels, weekdayLabels } = useMemo(() => ({
    monthLabels: Array.from({ length: 12 }, (_, month) =>
      formatDate(Date.UTC(2024, month, 1), { month: 'long', timeZone: 'UTC' }, locale)),
    // Starting on a Sunday keeps the option order aligned with cron's 0–6 weekdays.
    weekdayLabels: Array.from({ length: 7 }, (_, day) =>
      formatDate(Date.UTC(2024, 0, 7 + day), { weekday: 'long', timeZone: 'UTC' }, locale)),
  }), [locale]);

  function periodLabel(period: CronPeriod) {
    return translate(`automations.cronPeriod.${period}`);
  }

  function monthDayLabel(day: number) {
    return translate('automations.cronMonthDay', { day: locale === 'en-US' ? ordinal(day) : day });
  }

  function emit(next: CronState) {
    onChange(toCron(next));
  }

  function handlePeriodChange(period: string) {
    emit(changePeriod(state, period as CronPeriod));
  }

  function handleWeekDayChange(v: string) {
    emit({ ...state, weekDay: parseInt(v, 10) });
  }

  function handleMonthChange(v: string) {
    emit({ ...state, month: parseInt(v, 10) });
  }

  function handleMonthDayChange(v: string) {
    emit({ ...state, monthDay: parseInt(v, 10) });
  }

  function handleTimeChange(next: { hour: number; minute: number }) {
    emit({ ...state, hour: next.hour, minute: next.minute });
  }

  function handleMinuteChange(e: ChangeEvent<HTMLInputElement>) {
    const raw = parseInt(e.target.value, 10);
    if (Number.isNaN(raw)) return;
    emit({ ...state, minute: Math.max(0, Math.min(59, raw)) });
  }

  const { period, hour, minute, weekDay, monthDay, month } = state;

  const showMonth = period === 'year';
  const showMonthDay = period === 'month' || period === 'year';
  const showWeekDay = period === 'week';
  const showTime = period === 'day' || period === 'week' || period === 'month' || period === 'year';
  const showHourMinute = period === 'hour';

  return (
    <div className={cn('flex flex-col gap-1.5 border p-2 rounded-md', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Label>{translate('automations.cronEvery')}</Label>

        {/* Period selector */}
        <InlineSelect
          value={period}
          onValueChange={handlePeriodChange}
          renderValue={() => periodLabel(period)}
        >
          {PERIOD_ORDER.map((p) => (
            <SelectItem key={p} value={p}>
              {periodLabel(p)}
            </SelectItem>
          ))}
        </InlineSelect>

        {/* Year: month selector */}
        {showMonth && (
          <>
            <Label>{translate('automations.cronInMonth')}</Label>
            <InlineSelect
              value={String(month)}
              onValueChange={handleMonthChange}
              renderValue={(v) => monthLabels[parseInt(v, 10) - 1] ?? v}
            >
              {monthLabels.map((label, i) => (
                <SelectItem key={i + 1} value={String(i + 1)}>
                  {label}
                </SelectItem>
              ))}
            </InlineSelect>
          </>
        )}

        {/* Month / Year: day-of-month selector */}
        {showMonthDay && (
          <>
            <Label>{translate('automations.cronOnMonthDay')}</Label>
            <InlineSelect
              value={String(monthDay)}
              onValueChange={handleMonthDayChange}
              renderValue={(v) => monthDayLabel(parseInt(v, 10))}
            >
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {monthDayLabel(d)}
                </SelectItem>
              ))}
            </InlineSelect>
          </>
        )}

        {/* Week: day-of-week selector */}
        {showWeekDay && (
          <>
            <Label>{translate('automations.cronOnWeekday')}</Label>
            <InlineSelect
              value={String(weekDay)}
              onValueChange={handleWeekDayChange}
              renderValue={(v) => weekdayLabels[parseInt(v, 10)] ?? v}
            >
              {weekdayLabels.map((label, i) => (
                <SelectItem key={i} value={String(i)}>
                  {label}
                </SelectItem>
              ))}
            </InlineSelect>
          </>
        )}

        {/* Day / Week / Month / Year: time picker */}
        {showTime && (
          <>
            <Label>{translate('automations.cronAtTime')}</Label>
            <TimePicker hour={hour} minute={minute} onChange={handleTimeChange} />
          </>
        )}

        {/* Hour: minute-of-hour input */}
        {showHourMinute && (
          <>
            <Label>{translate('automations.cronAtMinute')}</Label>
            <Input
              type="number"
              min={0}
              max={59}
              value={minute}
              onChange={handleMinuteChange}
              className="h-7 w-[64px] px-2 text-sm"
            />
            <Label>{translate('automations.cronMinuteSuffix')}</Label>
          </>
        )}
      </div>

      {parseError && (
        <p className="text-foreground-destructive text-xs">
          {translate('automations.cronParseError')}
        </p>
      )}
    </div>
  );
}
