import { describe, expect, it } from 'vitest';
import { creationFailureCopy, sessionStartFailureLine, sessionStartUnreachable } from './session-input-failure-copy';
import { startFailureText } from './gugu-reason';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';

const translate = ((key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`) as SessionTranslate;
// owner 12-02 msg:d7980b6d, msg:54458bdc: a failed start shows its error as is — paths stay, nothing is masked.
const raw = "EPERM: operation not permitted, symlink 'C:\\Users\\a\\.copilot\\skills\\x' -> 'C:\\Users\\a\\.gugu\\y' (token sk-abc123)";

describe('the line a failed start shows', () => {
  it('says the error exactly as raised, with nothing put in front of it', () => {
    expect(sessionStartFailureLine({ message: raw }, translate)).toBe(raw);
  });

  it('keeps the plain retry line only when the error has no words', () => {
    expect(sessionStartFailureLine({ message: '  ' }, translate)).toBe('sessionError.startFailedRetry');
  });

  it('shows a session that could not start its error as is on the start page too', () => {
    expect(startFailureText(raw, translate)).toBe(raw);
  });
});

describe('a start that could not reach ChatGPT', () => {
  it('is said in words, with what was raised kept for 详情', () => {
    const message = 'Start failed while opening the engine session: workspace routing discovery timed out\ncode=-32603';
    expect(sessionStartUnreachable({ message }, translate)).toEqual({ text: 'sessionError.chatgptUnreachable', details: message });
  });

  // Words written for the person stay on the screen (owner 12-02, shuxue 12-19).
  it('is the only one: every other failure is left as raised', () => {
    for (const error of [
      { message: raw },
      { message: 'workspace routing discovery failed\ncode=-32603' },
      { message: 'The sandbox needs: sudo apt-get install bubblewrap', cause: { name: 'HarnessStartupError', message: 'x' } },
      { message: 'Could not read the config in this project: /home/a/.codex/config.toml' },
    ]) expect(sessionStartUnreachable(error, translate)).toBeNull();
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
