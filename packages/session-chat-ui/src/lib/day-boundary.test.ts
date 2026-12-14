import { afterEach, expect, it, vi } from 'vitest';
import { dayBoundaryLabel, msUntilNextLocalMidnight } from './day-boundary';

afterEach(() => { vi.unstubAllEnvs(); });

it.each([
  ['2024-09-07T23:59:58-04:00', '2024-09-08T01:00:00-03:00'], // midnight skipped
  ['2024-09-08T23:59:58-03:00', '2024-09-09T00:00:00-03:00'], // next midnight exists again
  ['2024-04-06T23:59:58-03:00', '2024-04-07T00:00:00-04:00'], // repeated last hour
  ['2024-12-31T23:59:58-03:00', '2025-01-01T00:00:00-03:00'],
])('refreshes the transcript separator as the local date changes after %s', (start, end) => {
  vi.stubEnv('TZ', 'America/Santiago');
  const now = Date.parse(start);
  const boundary = Date.parse(end);
  const label = (at: number) => dayBoundaryLabel(now, at, key => key, 'en-US');
  expect(label(boundary - 1)).toBe('transcript.today');
  expect(label(boundary)).toBe('transcript.yesterday');
  expect(msUntilNextLocalMidnight(now)).toBe(boundary - now);
});
