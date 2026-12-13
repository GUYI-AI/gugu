import { afterAll, beforeAll, expect, it } from 'vitest';
import { fromLocalInputValue, toLocalInputValue } from './session-schedule-edit';

const previousTimezone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = 'America/New_York';
});

afterAll(() => {
  if (previousTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = previousTimezone;
});

it('rejects a local time skipped by the spring-forward transition', () => {
  expect(fromLocalInputValue('2026-03-08T02:30')).toBeNull();
});

it.each(['2026-03-08T01:30', '2026-03-08T03:30', '2026-11-01T01:30'])(
  'round trips the existing wall time %s',
  (value) => {
    const timestamp = fromLocalInputValue(value);
    expect(timestamp === null ? null : toLocalInputValue(timestamp)).toBe(value);
  }
);
