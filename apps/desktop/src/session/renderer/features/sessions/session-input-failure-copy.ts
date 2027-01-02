import { safeFailureLine } from './gugu-reason';
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install';
import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';
import type { SessionFailure } from './stores/session-failure';

/** Known startup diagnostics pick a repair; the failed start itself says its error as is (sessionStartFailureLine). */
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
    unreachable: 'sessionError.chatgptUnreachable', 'discovery-failed': 'sessionError.chatgptReachableStartFailed', unknown: 'taskError.codexStartFailed',
    'provider-missing': 'sessionError.codexProviderMissing',
    'provider-mismatch': 'sessionError.codexProviderMismatch',
    'provider-policy': 'sessionError.codexProviderPolicy' } as const;
  return translate(copy[kind]);
}

/**
 * The line a failed start shows: the error exactly as it was raised, paths and all (owner 12-02 msg:d7980b6d,
 * msg:54458bdc; shuxue 12-19: the error is shown as is). The condition row's own word says it could not start; nothing is
 * put in front of the error. Only an error with no words falls back to the plain retry line.
 */
export function sessionStartFailureLine(error: { message: string }, translate: SessionTranslate): string {
  return error.message.trim() || translate('sessionError.startFailedRetry');
}

/** Only these two routing diagnostics go behind Details. A discovery failure alone says nothing about connectivity. */
export function sessionStartSummary(error: { message: string; startupReason?: unknown; cause?: unknown }, translate: SessionTranslate,
): { text: string; details: string } | null {
  const details = error.message.trim();
  const kind = codexStartupKind(error);
  if (kind === 'unreachable' || kind === 'discovery-failed') return { text: sessionStartupFailureCopy(error, translate), details };
  if ((kind === null || kind === 'unknown') && /(?:^|:\s)workspace routing discovery failed\s+code=-32603(?:, codexStartupKind=unknown)?$/.test(details)) {
    return { text: translate('sessionError.routingDiscoveryFailed'), details };
  }
  return null;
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
