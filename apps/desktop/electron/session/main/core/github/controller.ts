import { Result } from '@gugu/session-shared/result';
import { githubAccountService } from '@main/core/github/accounts/github-account-service-instance';
import { githubDeviceFlowService } from '@main/core/github/services/github-device-flow-service-instance';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { githubAuthErrorChannel, githubAuthSuccessChannel } from '@shared/events/githubEvents';
import type {
  GitHubAccountSummary,
  GitHubAuthResponse,
  GitHubImportCliAccountsResponse,
  GitHubRemoveAccountResponse,
  GitHubSetDefaultAccountResponse,
} from '@shared/github';
import { createRPCController } from '@shared/lib/ipc/rpc';

export const githubController = createRPCController({
  auth: async (ownerConnection: boolean = false): Promise<GitHubAuthResponse> => {
    let result: Awaited<ReturnType<typeof githubDeviceFlowService.start>>;
    try {
      result = await githubDeviceFlowService.start();
    } catch (error) {
      log.error('GitHub authentication failed:', error);
      events.emit(githubAuthErrorChannel, {
        error: 'device_flow_error',
        message: 'Authentication failed',
      });
      return { success: false, error: 'Authentication failed' };
    }

    if (!result.success) return result;

    try {
      const accountSummary = (await githubAccountService.listAccounts()).find(
        (candidate) => candidate.accountId === result.account.id
      );
      if (!accountSummary) {
        const message = 'Failed to register GitHub account';
        events.emit(githubAuthErrorChannel, { error: 'account_registration_failed', message });
        return { success: false, error: message };
      }

      // Owner metadata must be committed before its dialog reports success.
      if (!ownerConnection) events.emit(githubAuthSuccessChannel, { user: result.user });
      return { success: true, account: accountSummary, ...(ownerConnection ? { user: result.user } : {}) };
    } catch (error) {
      log.error('Failed to register GitHub account after device flow:', error);
      const message = 'Failed to register GitHub account';
      events.emit(githubAuthErrorChannel, {
        error: 'account_registration_failed',
        message,
      });
      return { success: false, error: message };
    }
  },

  listAccounts: (): Promise<GitHubAccountSummary[]> =>
    Result.tryAsync(async () => {
      // @@@3130 gh accounts are registered on the first read of the account list, not at boot: on a fresh profile
      // a boot-time write asked for the macOS Keychain password before the person had done anything.
      // The dynamic import keeps the encrypted secret store (electron.safeStorage) out of this module's load graph.
      const { githubAccountReconciliationService } = await import(
        '@main/core/github/accounts/github-account-reconciliation-instance'
      );
      // A failed import must not hide the accounts already registered.
      await githubAccountReconciliationService.reconcileOnce().catch((error: unknown) => {
        log.warn('Failed to reconcile GitHub accounts:', error);
      });
      return githubAccountService.listAccounts();
    }).unwrapOrElse((error) => {
      log.error('Failed to list GitHub accounts:', error);
      return [];
    }),

  importCliAccounts: (): Promise<GitHubImportCliAccountsResponse> =>
    Result.tryAsync<GitHubImportCliAccountsResponse>(async () => {
      const result = await githubAccountService.importCliAccounts();
      return result;
    }).unwrapOrElse((error) => {
      log.error('Failed to import GitHub CLI accounts:', error);
      return { success: false, error: 'Failed to import GitHub CLI accounts' };
    }),

  setDefaultAccount: (accountId: string): Promise<GitHubSetDefaultAccountResponse> =>
    Result.tryAsync<GitHubSetDefaultAccountResponse>(async () => {
      const account = await githubAccountService.setDefaultAccount(accountId);
      if (!account) return { success: false, error: 'GitHub account not found' };
      return { success: true, account };
    }).unwrapOrElse((error) => {
      log.error('Failed to set default GitHub account:', error);
      return { success: false, error: 'Failed to set default GitHub account' };
    }),

  removeAccount: (accountId: string): Promise<GitHubRemoveAccountResponse> =>
    Result.tryAsync<GitHubRemoveAccountResponse>(async () => {
      const accounts = await githubAccountService.removeAccount(accountId);
      if (!accounts) return { success: false, error: 'GitHub account not found' };
      return { success: true, accounts };
    }).unwrapOrElse((error) => {
      log.error('Failed to remove GitHub account:', error);
      return { success: false, error: 'Failed to remove GitHub account' };
    }),

  authCancel: (): Promise<{ success: true } | { success: false; error: string }> =>
    Result.tryAsync<{ success: true } | { success: false; error: string }>(async () => {
      githubDeviceFlowService.cancel();
      return { success: true };
    }).unwrapOrElse((error) => {
      log.error('Failed to cancel GitHub auth:', error);
      return { success: false, error: 'Failed to cancel' };
    }),
});
