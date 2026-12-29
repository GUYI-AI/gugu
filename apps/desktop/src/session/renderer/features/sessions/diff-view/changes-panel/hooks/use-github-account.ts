import { machineLibraryHost, type LibraryHost } from '@renderer/features/library/library-host';
import { getPrSyncStore } from '@renderer/features/projects/stores/project-selectors';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useGitHubAccounts } from '@renderer/lib/hooks/useGithubAccounts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionViewContext, useWorkspace } from '../../../session-view-context';

/** The machine the project is on: its GitHub accounts are the ones that open the project's pull requests. */
export function useProjectLibraryHost(): LibraryHost {
  const machine = machineRegistry.machineOf(useSessionViewContext().projectId);
  if (!machine) return machineLibraryHost(null);
  const device = remoteHostsStore.device(machine);
  return machineLibraryHost({
    deviceId: machine,
    deviceLabel: device?.label ?? machine,
    online: device?.isOnline ?? false,
    lastSeenAt: device?.lastSeenAt ?? null,
    hostKind: device?.hostKind,
  });
}

/** No GitHub account connected there, or the last reading of pull requests found none it could use; until either says so, there is one. */
export function useNeedsGitHubAccount(): boolean {
  const { projectId } = useSessionViewContext();
  const repositoryUrl = useWorkspace().gitRepository?.pullRequestRepositoryUrl;
  const accounts = useGitHubAccounts(useProjectLibraryHost());
  if (accounts.state === 'value' && accounts.value.length === 0) return true;
  const state = repositoryUrl ? getPrSyncStore(projectId)?.getState(repositoryUrl) : undefined;
  return state?.status === 'error' && Boolean(state.noAccount || state.accountRemoved || state.signedOutLogin);
}
