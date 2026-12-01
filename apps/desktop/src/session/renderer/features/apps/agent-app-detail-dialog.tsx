import { useId, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useInstalledMachines } from '@renderer/features/extensions/installed/use-installed-machines';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { MarketDetailDialog } from '../extensions/panel/market-detail-dialog';
import { MarketAgentDetail } from '../extensions/panel/market-detail-agent';

const AgentSettingsDevice = observer(function AgentSettingsDevice({ onSelect }: { onSelect: (deviceId?: string) => void }) {
  const { translate } = useSessionMessages();
  const host = useLibraryHost();
  const machines = useInstalledMachines();
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-border px-6 py-3 text-sm">
      <span>{translate('agentsPage.configureOn')}</span>
      <MachinePicker testId="agent-settings-device" machines={machines} selectedId={host.remote?.deviceId ?? LOCAL_IMPORT_DEVICE}
        onSelect={id => onSelect(id === LOCAL_IMPORT_DEVICE ? undefined : id)} />
    </div>
  );
});

export function AgentAppDetailDialog({ agentId, onClose, onCreate, onConfigureDevice, initialAdvanced = false }: {
  agentId: string;
  onClose: () => void;
  onCreate: () => void;
  onConfigureDevice?: (deviceId?: string) => void;
  initialAdvanced?: boolean;
}) {
  const titleId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(initialAdvanced);
  return (
    <MarketDetailDialog onClose={onClose} titleId={titleId}
      finalFocus={initialAdvanced ? () => document.querySelector<HTMLElement>(`[data-installed-id="${CSS.escape(agentId)}"]`) ?? false : undefined}>
      <MarketAgentDetail agentId={agentId} titleId={titleId} onCreate={onCreate}
        advancedOpen={advancedOpen} onToggleAdvanced={() => setAdvancedOpen(open => !open)} />
      {onConfigureDevice && <AgentSettingsDevice onSelect={deviceId => {
        setAdvancedOpen(true);
        onConfigureDevice(deviceId);
      }} />}
    </MarketDetailDialog>
  );
}
