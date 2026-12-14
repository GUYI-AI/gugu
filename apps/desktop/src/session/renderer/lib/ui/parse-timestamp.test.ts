import { expect, it } from 'vitest';
import { parseTimestamp } from './parse-timestamp';

it.each([
  '2026-12-13T11:10:26-08:00',
  '2026-12-13T15:40:26-0330',
  '2026-12-14T03:10:26+08:00',
  '2026-12-13T19:10:26Z',
  '2026-12-13 19:10:26',
])('respects explicit offsets and assumes UTC only when absent: %s', (value) => {
  expect(parseTimestamp(value)?.toISOString()).toBe('2026-12-13T19:10:26.000Z');
});
