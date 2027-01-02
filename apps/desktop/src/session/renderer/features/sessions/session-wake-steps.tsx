// A conversation already on this computer is drawn while its cloud computer wakes: the steps sit above its composer.
import { observer } from 'mobx-react-lite';
import { CloudWakeSteps } from '@/components/cloudComputer/WakeSteps';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { machineRegistry } from '@renderer/lib/machine-routing';

export const SessionWakeSteps = observer(function SessionWakeSteps({ projectId }: { projectId: string }) {
  const deviceId = machineRegistry.machineOf(projectId);
  if (!deviceId || remoteHostsStore.connectionState(deviceId) !== 'waking') return null;
  return <CloudWakeSteps deviceId={deviceId} />;
});
