import { describe, expect, it } from 'vitest';
import { formatRunError } from './automation-run-format';

// The reason is read on the run's own row, so a skip the person caused must not show as `queue:trigger_changed`.
describe('formatRunError', () => {
  it.each(['deadline_exceeded', 'previous_running', 'disabled', 'trigger_changed', 'manually_stopped'])('says %s in words', (code) => {
    expect(formatRunError(((key: string) => key) as never, { step: 'queue', code })).toMatch(/^automations\.errorQueue/);
  });
});
