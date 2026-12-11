import { safeFailureLine } from './gugu-reason';
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install';
import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { describeSessionFailure, type SessionTranslate } from './stores/session-failure-message';
import type { SessionFailure } from './stores/session-failure';
import type { StageName } from '@gugu/core/local/session-life/types';
import type { AcpStartStage } from '@gugu/session-core/acp';
import { startWordOf } from '@shared/core/sessions/session-life';

/** Known startup diagnostics have a specific repair; any other start failure says its stage and its error as is (sessionStartFailureLine). */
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
 * The line a failed start shows: a known Codex diagnostic gets its repair; anything else says which stage failed and the
 * error exactly as it was raised, paths and all (owner 12-02 msg:d7980b6d, msg:54458bdc: a failed start shows its error
 * as is). Only an error with no words falls back to the plain retry line.
 */
export function sessionStartFailureLine(error: { message: string }, where: { at: StageName; step?: AcpStartStage | null } | null, translate: SessionTranslate): string {
  if (isCodexStartupFailure(error)) return sessionStartupFailureCopy(error, translate);
  const said = error.message.trim();
  if (!said) return translate('sessionError.startFailedRetry');
  const word = where ? startWordOf(where.at, where.step) : undefined;
  // The stage in the words the live line used while it was starting (`startPhaseLabel`), not its internal name.
  const stage = word === undefined ? null : translate(word === null ? 'transcript.connecting' : `transcript.startWord.${word}`);
  return stage
    ? translate('sessionError.startFailedAtError', { stage, error: said })
    : translate('sessionError.startFailedError', { error: said });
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
