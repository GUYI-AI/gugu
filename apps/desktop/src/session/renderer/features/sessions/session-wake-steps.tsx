// A conversation already on this computer is drawn while its cloud computer wakes: one block above its composer says so,
// with the steps (the transcript draws no line of its own for it then).
import { observer } from 'mobx-react-lite';
import { CloudWakeSteps } from '@/components/cloudComputer/WakeSteps';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

export function wakingMachine(deviceId: string | null | undefined): boolean {
  return !!deviceId && remoteHostsStore.connectionState(deviceId) === 'waking';
}

export const SessionWakeSteps = observer(function SessionWakeSteps({ projectId }: { projectId: string }) {
  const { translate } = useSessionMessages();
  const deviceId = machineRegistry.machineOf(projectId);
  if (!deviceId || !wakingMachine(deviceId)) return null;
  return (
    <div className="flex flex-col items-center text-foreground-muted">
      <p className="m-0 font-sans text-sm" role="status">
        {translate('remoteHost.status.waking', { device: remoteHostsStore.device(deviceId)?.label ?? deviceId })}
      </p>
      <CloudWakeSteps deviceId={deviceId} />
    </div>
  );
});
