import { translateSessionMessage } from '@renderer/localization/locale-store';
import { messageForUser } from '@/lib/userFacingError';
import React, { useCallback, useEffect } from 'react';
import { events, rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import {
  githubAuthErrorChannel,
  githubAuthSuccessChannel,
} from '@shared/events/githubEvents';
import type { GitHubUser } from '@shared/github';
import { toast as sayToast, useToast } from '../hooks/use-toast';
import { refreshGitHubAccountState, useGitHubAccounts } from '../hooks/useGithubAccounts';

/** This machine's GitHub sign-in events: a device-flow outcome is said, and a connected account refreshes the lists. */
export function GithubContextProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  // The first read of this machine's accounts registers its gh logins (github.listAccounts): read them with the app,
  // so they are in place before a page asks whether GitHub is connected.
  useGitHubAccounts();

  const handleDeviceFlowSuccess = useCallback(
    (flowUser: GitHubUser) => {
      log.info('[GithubContext] auth success via device flow', { user: flowUser?.login });
      refreshGitHubAccountState();
      toast({
        title: 'Connected to GitHub',
        description: `Signed in as ${flowUser?.login || flowUser?.name || 'user'}`,
      });
    },
    [toast]
  );

  const handleDeviceFlowError = useCallback(
    (error: string) => {
      toast({
        title: translateSessionMessage('github.authFailed'),
        description: messageForUser(error),
        variant: 'destructive',
      });
    },
    [toast]
  );

  useEffect(() => {
    const cleanupSuccess = events.on(githubAuthSuccessChannel, (data) => {
      log.info('[GithubContext] received githubAuthSuccessChannel event', {
        user: data.user?.login,
      });
      handleDeviceFlowSuccess(data.user);
    });
    const cleanupError = events.on(githubAuthErrorChannel, (data) => {
      log.info('[GithubContext] received githubAuthErrorChannel event', {
        message: data.message || data.error,
      });
      handleDeviceFlowError(data.message || data.error);
    });

    return () => {
      cleanupSuccess();
      cleanupError();
    };
  }, [handleDeviceFlowSuccess, handleDeviceFlowError]);

  return <>{children}</>;
}

/** Cancel this machine's device flow, and say so. */
export function cancelGithubConnect(): void {
  void rpc.github.authCancel();
  sayToast({
    title: 'GitHub connection unsuccessful',
    description: 'Device flow was canceled',
  });
}
