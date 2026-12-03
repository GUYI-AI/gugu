import React, { useMemo } from 'react';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { formatAbsoluteTime } from './absolute-time-format';
import { parseTimestamp } from './parse-timestamp';

type AbsoluteTimeProps = {
  value: string | number | Date;
  className?: string;
  /** When true, includes the year regardless of recency. */
  includeYear?: boolean;
  showTimeZone?: boolean;
};

export const AbsoluteTime: React.FC<AbsoluteTimeProps> = ({ value, className, includeYear, showTimeZone }) => {
  const { locale } = useSessionMessages();
  const date = useMemo(() => parseTimestamp(value), [value]);
  if (!date) return <span className={className}>—</span>;

  return (
    <time className={className} dateTime={date.toISOString()}>
      {formatAbsoluteTime(date, locale, { includeYear, showTimeZone })}
    </time>
  );
};
