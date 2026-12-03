import { observer } from 'mobx-react-lite';
import { useReplica } from '@/lib/replica';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import type { MachineChoice } from '@renderer/features/remote-hosts/machine-choice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useInstalledMachines } from '@renderer/features/apps/installed/use-installed-machines';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { managementAgent } from '@renderer/lib/stores/agent-replicas';
import { agentVersion } from '@renderer/features/settings/agents-page/AgentSourceList';
import { marketAgentInstallPlan } from './market-agent-install-plan';

export function agentDetailHost(deviceId: string) {
  const device = remoteHostsStore.device(deviceId);
  return machineLibraryHost({
    deviceId,
    deviceLabel: device?.label ?? deviceId,
    online: device?.isOnline ?? false,
    lastSeenAt: device?.lastSeenAt ?? null,
    hostKind: device?.hostKind,
  });
}

function AgentDeviceVersion({ agentId, device }: { agentId: string; device: MachineChoice }) {
  const { translate } = useSessionMessages();
  const reading = useReplica(managementAgent, [device.isLocal ? null : device.id, agentId], { read: device.isLocal || device.isOnline });
  const agent = reading.state === 'value' ? reading.value : null;
  if (!agent?.reading) return translate(reading.state === 'unknown' && (device.isLocal || device.isOnline)
    ? 'agentsPage.checking' : 'agentsPage.sourceVersionUnknown');
  if (agent.reading === 'not-detected') return translate('agentsPage.notInstalled');
  const update = agent.updateAvailable || !!marketAgentInstallPlan(agent);
  return <>
    {agentVersion(agent.version) ?? translate('agentsPage.sourceVersionUnknown')}
    {update && <span role="img" aria-label={translate('agentsPage.updateAvailable')} className="ml-1.5 inline-block size-1.5 rounded-full bg-foreground" />}
  </>;
}

export const MarketAgentDevices = observer(function MarketAgentDevices({ agentId, deviceId, onSelect }: {
  agentId: string;
  deviceId: string | null;
  onSelect: (deviceId: string | null) => void;
}) {
  const machines = useInstalledMachines();
  return <MachinePicker testId="agent-settings-device" machines={machines} offlineSelectable align="end" outlined hideConnectionDot
    selectedId={deviceId ?? LOCAL_IMPORT_DEVICE}
    onSelect={id => onSelect(id === LOCAL_IMPORT_DEVICE ? null : id)}
    metaOf={device => <AgentDeviceVersion agentId={agentId} device={device} />} />;
});
