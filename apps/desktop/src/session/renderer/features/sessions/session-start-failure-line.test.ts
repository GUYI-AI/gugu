import { describe, expect, it } from 'vitest';
import { creationFailureCopy, sessionStartFailure } from './session-input-failure-copy';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';

const translate = ((key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`) as SessionTranslate;
// What a start raised is kept whole — paths stay, nothing is masked — behind 详情; the row says one plain line.
const raw = "EPERM: operation not permitted, symlink 'C:\\Users\\a\\.copilot\\skills\\x' -> 'C:\\Users\\a\\.gugu\\y' (token sk-abc123)";
const routing = 'Start failed while opening the engine session (/opt/gugu), after 45.1s in this step: workspace routing discovery timed out\ncode=-32603';

describe('what a failed start says', () => {
  it('says to retry when the cause is not known, with the error exactly as raised in the details', () => {
    expect(sessionStartFailure({ message: raw }, translate)).toEqual({ text: 'sessionError.startFailedRetry', details: raw });
  });

  it('offers no details when the error has no words', () => {
    expect(sessionStartFailure({ message: '  ' }, translate)).toEqual({ text: 'sessionError.startFailedRetry' });
  });

  it('says ChatGPT could not be reached when Codex gave up waiting for it', () => {
    expect(sessionStartFailure({ message: routing }, translate)).toEqual({ text: 'sessionError.chatgptUnreachable', details: routing });
  });

  it('does not blame the network for a discovery Codex only says failed', () => {
    expect(sessionStartFailure({ message: 'workspace routing discovery failed\ncode=-32603' }, translate).text)
      .toBe('sessionError.startFailedRetry');
  });

  it('keeps the repair a typed Codex reason has, from the cause the host kept', () => {
    expect(sessionStartFailure({ message: raw, cause: { data: { codexStartupKind: 'permission' } } }, translate).text)
      .toBe('taskError.codexPermission');
  });

  it('says a Gugu-side reason in Gugu\'s words, with nothing behind it', () => {
    expect(sessionStartFailure({ message: 'Error: gugu-models:signed-out' }, translate)).toEqual({ text: 'guguCatalog.reason.signed-out' });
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
