import { describe, expect, it } from 'vitest';
import { creationFailureCopy, sessionStartFailureLine } from './session-input-failure-copy';
import { startFailureText } from './gugu-reason';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';

const translate = ((key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`) as SessionTranslate;
// owner 12-02 msg:d7980b6d, msg:54458bdc: a failed start shows its error as is — paths stay, nothing is masked.
const raw = "EPERM: operation not permitted, symlink 'C:\\Users\\a\\.copilot\\skills\\x' -> 'C:\\Users\\a\\.gugu\\y' (token sk-abc123)";

describe('the line a failed start shows', () => {
  it('says the stage in the start words and the error exactly as raised', () => {
    expect(sessionStartFailureLine({ message: raw }, { at: 'capabilities' }, translate))
      .toBe(`sessionError.startFailedAtError${JSON.stringify({ stage: 'transcript.startWord.prepare', error: raw })}`);
  });

  it('names the engine step a channel failure stopped on, and the model service for platform', () => {
    expect(sessionStartFailureLine({ message: raw }, { at: 'channel', step: 'opening-session' }, translate))
      .toBe(`sessionError.startFailedAtError${JSON.stringify({ stage: 'transcript.startWord.session', error: raw })}`);
    expect(sessionStartFailureLine({ message: raw }, { at: 'platform' }, translate))
      .toBe(`sessionError.startFailedAtError${JSON.stringify({ stage: 'transcript.connecting', error: raw })}`);
  });

  it('says the error alone when no stage is known', () => {
    expect(sessionStartFailureLine({ message: raw }, null, translate)).toBe(`sessionError.startFailedError${JSON.stringify({ error: raw })}`);
  });

  it('keeps the plain retry line only when the error has no words', () => {
    expect(sessionStartFailureLine({ message: '  ' }, { at: 'workspace' }, translate)).toBe('sessionError.startFailedRetry');
  });

  it('shows a session that could not start its error as is on the start page too', () => {
    expect(startFailureText(raw, translate)).toBe(raw);
  });
});

describe('the line a failed creation shows', () => {
  it('keeps a refusal’s safe first line but does not show raw setup diagnostics', () => {
    const detail = '此文件夹正在其他项目中使用。请先在群详情中处理项目归属。';
    expect(creationFailureCopy({ kind: 'raw', detail: detail + '\nat host' }, translate)).toBe(detail);
    const setup = { kind: 'setup-step-failed', stepKind: 'workspace-acquire', stepErrorType: 'error', detail } as const;
    expect(creationFailureCopy(setup, translate)).toBe('sessionError.createSetupFailed');
    expect(describeSessionFailure(setup, translate)).toBe('sessionError.setupStepFailed');
    const missing = { kind: 'workspace-folder-missing', path: '/fixture/removed folder' } as const;
    const missingCopy = 'sessionImport.error.projectNotFound' + JSON.stringify({ name: missing.path });
    expect(describeSessionFailure(missing, translate)).toBe(missingCopy);
    expect(creationFailureCopy(missing, translate)).toBe(missingCopy);
  });
});
