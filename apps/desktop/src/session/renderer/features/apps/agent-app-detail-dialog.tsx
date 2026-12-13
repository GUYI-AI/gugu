import { useId, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { LibraryHostProvider, LOCAL_LIBRARY_HOST, useLibraryHost } from '@renderer/features/library/library-host';
import { agentDetailHost, MarketAgentDevices } from './panel/market-detail-agent-devices';
import { MarketDetailDialog } from './panel/market-detail-dialog';
import { MarketAgentDetail } from './panel/market-detail-agent';

export const AgentAppDetailDialog = observer(function AgentAppDetailDialog({ agentId, onClose, restoreInstalledFocus = false }: {
  agentId: string;
  onClose: () => void;
  restoreInstalledFocus?: boolean;
}) {
  const titleId = useId();
  const outerHost = useLibraryHost();
  const [deviceId, setDeviceId] = useState(outerHost.remote?.deviceId ?? null);
  const [tab, setTab] = useState<'program' | 'advanced'>('program');
  const host = deviceId === (outerHost.remote?.deviceId ?? null) ? outerHost : deviceId ? agentDetailHost(deviceId) : LOCAL_LIBRARY_HOST;
  return (
    <MarketDetailDialog onClose={onClose} titleId={titleId} fixed={{ width: '520px', height: '492px' }}
      finalFocus={restoreInstalledFocus ? () => document.querySelector<HTMLElement>(`[data-installed-id="${CSS.escape(agentId)}"]`) ?? false : undefined}>
      <LibraryHostProvider value={host}>
        <MarketAgentDetail key={host.key} agentId={agentId} titleId={titleId}
          tab={tab} onTabChange={setTab}
          devices={<MarketAgentDevices agentId={agentId} deviceId={deviceId} onSelect={setDeviceId} />} />
      </LibraryHostProvider>
    </MarketDetailDialog>
  );
});
