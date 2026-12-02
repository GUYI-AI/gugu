import { describe, expect, it } from 'vitest';
import { sessionStartFailureLine } from './session-input-failure-copy';
import type { SessionTranslate } from './stores/session-failure-message';

const translate = ((key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`) as SessionTranslate;
const eperm = { message: "EPERM: operation not permitted, symlink 'C:\\Users\\a\\.copilot\\skills\\x' -> 'C:\\Users\\a\\.gugu\\y'" };

describe('the line a failed start shows', () => {
  it('names the stage and the error code, never the error text', () => {
    const line = sessionStartFailureLine(eperm, { stage: 'capabilities', code: 'EPERM' }, translate);
    expect(line).toBe('taskError.startFailedAtCode{"stage":"capabilities","code":"EPERM"}');
    expect(line).not.toContain('Users');
  });

  it('names the stage alone when the error has no code', () => {
    expect(sessionStartFailureLine({ message: 'boom' }, { stage: 'workspace', code: null }, translate))
      .toBe('taskError.startFailedAt{"stage":"workspace"}');
  });

  it('keeps the plain retry line when the failure is not a failed start stage', () => {
    expect(sessionStartFailureLine({ message: 'boom' }, { stage: null, code: null }, translate)).toBe('sessionError.startFailedRetry');
  });
});
