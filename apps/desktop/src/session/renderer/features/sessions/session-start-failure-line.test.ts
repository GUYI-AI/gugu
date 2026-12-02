import { describe, expect, it } from 'vitest';
import { sessionStartFailureLine } from './session-input-failure-copy';
import { startFailureText } from './gugu-reason';
import type { SessionTranslate } from './stores/session-failure-message';

const translate = ((key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`) as SessionTranslate;
// owner 12-02 msg:d7980b6d, msg:54458bdc: a failed start shows its error as is — paths stay, nothing is masked.
const raw = "EPERM: operation not permitted, symlink 'C:\\Users\\a\\.copilot\\skills\\x' -> 'C:\\Users\\a\\.gugu\\y' (token sk-abc123)";

describe('the line a failed start shows', () => {
  it('says the stage and the error exactly as raised', () => {
    expect(sessionStartFailureLine({ message: raw }, 'capabilities', translate))
      .toBe(`sessionError.startFailedAtError${JSON.stringify({ stage: 'capabilities', error: raw })}`);
  });

  it('says the error alone when no stage is known', () => {
    expect(sessionStartFailureLine({ message: raw }, null, translate)).toBe(`sessionError.startFailedError${JSON.stringify({ error: raw })}`);
  });

  it('keeps the plain retry line only when the error has no words', () => {
    expect(sessionStartFailureLine({ message: '  ' }, 'workspace', translate)).toBe('sessionError.startFailedRetry');
  });

  it('shows a session that could not start its error as is on the start page too', () => {
    expect(startFailureText(raw, translate)).toBe(raw);
  });
});
