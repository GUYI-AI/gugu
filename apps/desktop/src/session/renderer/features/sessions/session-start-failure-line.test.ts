import { describe, expect, it } from 'vitest';
import { creationFailureCopy, sessionStartFailureLine, sessionStartSummary } from './session-input-failure-copy';
import { failureText, startFailureText } from './gugu-reason';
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

describe('Codex workspace routing during startup', () => {
  it('is said in words, with what was raised kept for 详情', () => {
    const message = 'Start failed while opening the agent session: workspace routing discovery timed out\ncode=-32603';
    expect(sessionStartSummary({ message }, translate)).toEqual({ text: 'sessionError.chatgptUnreachable', details: message });
  });

  it.each([' ', '\n'])('keeps the complete discovery failure behind Details regardless of line wrapping (%j)', wrap => {
    const message = `Start failed while opening the agent session (/Applications/Test.app),${wrap}after 2.2s in this step, 2.3s since the start began: workspace routing discovery failed\ncode=-32603`;
    expect(sessionStartSummary({ message }, translate)).toEqual({ text: 'sessionError.routingDiscoveryFailed', details: message });
  });

  it('accepts the unknown startup tag appended to the same diagnostic', () => {
    const message = 'workspace routing discovery failed\ncode=-32603, codexStartupKind=unknown';
    expect(sessionStartSummary({ message, startupReason: 'unknown' }, translate)).toEqual({ text: 'sessionError.routingDiscoveryFailed', details: message });
  });

  // Words written for the person stay on the screen (owner 12-02, shuxue 12-19).
  it('leaves other codes, actionable errors and unrelated internal errors as raised', () => {
    for (const error of [
      { message: raw },
      { message: 'workspace routing discovery failed\ncode=-32000' },
      { message: 'workspace routing discovery unauthorized (401)\ncode=-32603' },
      { message: 'workspace routing discovery failed: check your configuration\ncode=-32603' },
      { message: 'Check your configuration\ncode=-32603' },
      { message: 'The sandbox needs: sudo apt-get install bubblewrap', cause: { name: 'HarnessStartupError', message: 'x' } },
      { message: 'Could not read the config in this project: /home/a/.codex/config.toml' },
    ]) expect(sessionStartSummary(error, translate)).toBeNull();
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

describe('a failure nobody can explain', () => {
  it('is called unknown, without naming Gugu, at start and in a turn', () => {
    expect(startFailureText('gugu-models:unknown', translate)).toBe('guguCatalog.reason.unknown-start');
    expect(startFailureText('  ', translate)).toBe('guguCatalog.reason.unknown-start');
    expect(failureText('', translate)).toBe('guguCatalog.reason.unknown');
  });

  it('a refusal shows the status and reason code it carried', () => {
    expect(failureText('gugu-models:refused:403/agent_not_owned', translate)).toBe('guguCatalog.reason.refused{"code":"403 / agent_not_owned"}');
    expect(failureText('gugu-models:refused:429', translate)).toBe('guguCatalog.reason.refused-uncoded{"code":"429"}');
  });
});

describe('this machine failing', () => {
  it('asks to retry on the start page, where that is the button, and to resend elsewhere', () => {
    for (const reason of ['local-failure', 'host-failure']) {
      expect(startFailureText(`gugu-models:${reason}`, translate)).toBe(`guguCatalog.reason.${reason}-start`);
      expect(failureText(`gugu-models:${reason}`, translate)).toBe(`guguCatalog.reason.${reason}`);
    }
  });

  it('a refusal that arrived without its status says so without empty brackets', () => {
    expect(failureText('gugu-models:refused', translate)).toBe('guguCatalog.reason.refused-bare');
  });
});
