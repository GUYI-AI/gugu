import type { AgentPayload, Installation, InstallOption, InstallMethod } from '@shared/core/agents/agent-payload';
import { isManagedInstallOption } from './installation-sources';
import type { HarnessState } from './harness-state';
import { resolveManagedUpdate, resolveUpdateAction } from './update-action';

export function managedInstallOption(options: InstallOption[], registry: string | undefined) {
  return options.find((option) =>
    isManagedInstallOption(option) && (registry === undefined || option.registry === registry)
  ) ?? options.find(isManagedInstallOption);
}

export function resolveManagedSourceUpdate({
  agent,
  managedCopy,
  managedInstall,
  registry,
}: {
  agent: AgentPayload | undefined;
  managedCopy: Installation | undefined;
  managedInstall: { method: InstallMethod } | undefined;
  registry: string | undefined;
}) {
  if (!managedCopy?.updateAvailable) return null;
  return resolveManagedUpdate({
    updateAction: resolveUpdateAction(agent, managedCopy, registry, agent?.id ?? ''),
    managedInstall,
    registry,
  });
}

export function canUninstallManagedSource(
  agent: AgentPayload | undefined,
  installation: Installation | undefined,
  state: HarnessState,
): boolean {
  if (agent?.capabilities.hostDependency.uninstall?.kind !== 'package-manager') return false;
  if (state === 'installing') return false;
  if (state === 'not-installed') return false;
  return installation?.provenance.ours === true;
}
