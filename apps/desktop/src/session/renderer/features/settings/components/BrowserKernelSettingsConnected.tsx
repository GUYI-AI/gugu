import { useEffect, useState } from 'react';
import { replica, useReplica } from '@/lib/replica';
import { messageForUser } from '@/lib/userFacingError';
import { SettingsNote } from '@/components/settings/SettingsPrimitives';
import { Unknown } from '@/components/ui/Unknown';
import { rpc } from '@renderer/lib/ipc';
import { openAppsLocation } from '@renderer/features/apps/apps-location';
import type { BrowserKernelStatus } from '@shared/browser-kernel';
import { BrowserKernelSettings } from './BrowserKernelSettings';

/** Device-owned status, without a snapshot: installation progress must be read from the current installer. */
const kernelStatus = replica({
  name: 'browserKernelStatus', scope: 'device', refreshEvery: 500, keep: 60_000,
  read: () => rpc.browser.kernelStatus(),
});

export function BrowserKernelSettingsConnected({ onInstalled }: { onInstalled?: () => void } = {}) {
  const reading = useReplica(kernelStatus, []);
  const [error, setError] = useState<unknown>(null);
  const status: BrowserKernelStatus | null = reading.state === 'value' ? reading.value : null;
  useEffect(() => { if (status?.installation) onInstalled?.(); }, [status?.installation, onInstalled]);
  const readError = reading.state === 'unknown' ? null : reading.error;
  return <>
    {reading.state === 'unknown' && <Unknown className="h-8 w-full" />}
    {status && <BrowserKernelSettings status={status} onError={setError}
      openComputerUse={() => openAppsLocation({ tab: 'market', detail: { extensionId: 'computer-use' } })}
      action={async action => {
      await rpc.browser.kernelAction(action);
      // Invalidate instead of replacing a concurrently polled value with an older action response.
      await kernelStatus.refresh();
      setError(null);
    }} />}
    {(error != null || readError != null) && <SettingsNote tone="danger">{messageForUser(error ?? readError)}</SettingsNote>}
  </>;
}
