import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import type { SessionTranslate } from './stores/session-failure-message';
import type { SessionFailure } from './stores/session-failure';

/** Known startup diagnostics have a specific repair; any other start failure names its stage and code (sessionStartFailureLine). */
export function codexNeedsUpgrade(reason: unknown): boolean {
  return codexStartupKind(reason) === 'version';
}

export function isCodexStartupFailure(reason: unknown): boolean { return codexStartupKind(reason) !== null; }

export function sessionStartupFailureCopy(reason: unknown, translate: SessionTranslate): string {
  const kind = codexStartupKind(reason);
  if (kind === null) return translate('sessionError.startFailedRetry');
  const copy = { version: 'sessionError.codexUpgrade', missing: 'taskError.codexMissing',
    permission: 'taskError.codexPermission', configuration: 'taskError.codexConfiguration',
    protocol: 'taskError.codexProtocol', exited: 'taskError.codexExited', timeout: 'taskError.codexTimeout',
    unknown: 'taskError.codexStartFailed',
    'provider-missing': 'sessionError.codexProviderMissing',
    'provider-mismatch': 'sessionError.codexProviderMismatch',
    'provider-policy': 'sessionError.codexProviderPolicy' } as const;
  return translate(copy[kind]);
}

/**
 * The line a failed start shows: a known Codex diagnostic gets its repair; anything else names the stage that failed and
 * the error's code (EPERM, EEXIST…), so the person has a keyword to report. The error's own words stay in the host log.
 */
export function sessionStartFailureLine(
  error: { message: string },
  failed: { stage: string | null; code: string | null },
  translate: SessionTranslate,
): string {
  if (isCodexStartupFailure(error)) return sessionStartupFailureCopy(error, translate);
  if (!failed.stage) return translate('sessionError.startFailedRetry');
  return failed.code
    ? translate('taskError.startFailedAtCode', { stage: failed.stage, code: failed.code })
    : translate('taskError.startFailedAt', { stage: failed.stage });
}

/** Creation errors are application failures, unlike raw failed-turn contents in the transcript. */
export function creationFailureCopy(failure: SessionFailure, translate: SessionTranslate): string {
  switch (failure.kind) {
    case 'attachment-host-update-required': return translate('composer.attachmentHostUpdateRequired');
    case 'raw': return isCodexStartupFailure(failure) ? sessionStartupFailureCopy(failure, translate) : translate('sessionError.createFailedRetry');
    case 'harness-unavailable': return translate(failure.reason === 'updating' ? 'sessionError.harnessUpdating' : 'sessionError.harnessMissing', { harnessName: failure.harnessName });
    case 'project-not-found': return translate('sessionError.createProjectMissing');
    case 'workspace-no-intent':
    case 'workspace-missing': return translate('sessionError.createWorkspaceMissing');
    case 'setup-step-failed': return translate('sessionError.createSetupFailed');
    case 'provision-timeout': return translate('sessionError.createTimedOut');
  }
}
