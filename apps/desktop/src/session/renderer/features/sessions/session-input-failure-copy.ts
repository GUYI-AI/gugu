import { guguStartFailureText, safeFailureLine } from './gugu-reason';
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install';
import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';
import type { SessionFailure } from './stores/session-failure';

/** Known startup diagnostics pick a repair. */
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
    unreachable: 'sessionError.chatgptUnreachable', unknown: 'taskError.codexStartFailed',
    'provider-missing': 'sessionError.codexProviderMissing',
    'provider-mismatch': 'sessionError.codexProviderMismatch',
    'provider-policy': 'sessionError.codexProviderPolicy' } as const;
  return translate(copy[kind]);
}

/**
 * What a failed start says, for every engine: one line a person can act on, with what was raised kept behind 详情
 * (`details`). A Gugu-side reason or a repairable assistant file is already such a line and has no details.
 */
export function sessionStartFailure(
  error: { message: string; startupReason?: unknown; cause?: unknown }, translate: SessionTranslate, device: string | null = null, offline = false,
): { text: string; details?: string } {
  const message = error.message.trim();
  const gugu = guguStartFailureText(message, translate, device, offline);
  if (gugu) return { text: gugu };
  const kind = codexStartupKind(error);
  return {
    text: kind && kind !== 'unknown' ? sessionStartupFailureCopy(error, translate) : translate('sessionError.startFailedRetry'),
    ...(message ? { details: message } : {}),
  };
}

/** Creation errors are application failures, unlike raw failed-turn contents in the transcript. */
export function creationFailureCopy(failure: SessionFailure, translate: SessionTranslate): string {
  switch (failure.kind) {
    case 'attachment-host-update-required': return translate('composer.attachmentHostUpdateRequired');
    case 'raw': return isCodexStartupFailure(failure) ? sessionStartupFailureCopy(failure, translate) : safeFailureLine(failure.detail) || translate('sessionError.createFailedRetry');
    // One sentence in the UI language: not installed, why, what to do. The installer's stages stay in the log.
    case 'harness-unavailable': return failure.installError ? translate('sessionError.harnessInstallFailed', {
      harnessName: failure.harnessName, explanation: getAgentInstallErrorPresentation(failure.installError, { translate }).message,
    }) : describeSessionFailure(failure, translate);
    case 'project-not-found': return translate('sessionError.createProjectMissing');
    case 'workspace-no-intent':
    case 'workspace-missing': return translate('sessionError.createWorkspaceMissing');
    case 'workspace-folder-missing': return translate('sessionImport.error.projectNotFound', { name: failure.path });
    case 'setup-step-failed': return translate('sessionError.createSetupFailed');
    case 'provision-timeout': return translate('sessionError.createTimedOut');
  }
}
