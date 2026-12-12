import { useEffect, useMemo, useState } from 'react';
import { useLocale } from '@/i18n/useLocale';
import { formatRelativeTimeParts } from '@/i18n/format';
import { parseTimestamp } from './parse-timestamp';

type RelativeTimeProps = {
  value: string | number | Date;
  className?: string;
  /** Abbreviated local units. `ago` includes the direction suffix. */
  compact?: boolean;
  ago?: boolean;
};

export function RelativeTime({ value, className, compact, ago }: RelativeTimeProps) {
  const { resolvedLocale } = useLocale();
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const date = useMemo(() => parseTimestamp(value), [value]);
  if (!date) return <span className={className}>—</span>;
  const parts = formatRelativeTimeParts(date, compact
    ? { mode: 'compact', addSuffix: Boolean(ago), locale: resolvedLocale }
    : { mode: 'strict', locale: resolvedLocale });
  if (!parts) return <span className={className}>—</span>;
  return (
    <time className={className} dateTime={date.toISOString()}>
      {parts.map((part, index) => compact && part.type === 'suffix'
        ? <span key={index} className="text-foreground-muted">{part.value}</span>
        : part.value)}
    </time>
  );
}
