import { useConfirm } from '@renderer/lib/modal/modal-surface';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { uninstallAgentWithToast } from './uninstall-agent-with-toast';

/** Asks before uninstalling an agent, wherever the button is (Settings › Agents, the market details). */
export function useConfirmAgentUninstall() {
  const { translate } = useSessionMessages();
  const confirm = useConfirm();
  return (name: string, uninstall: () => Promise<void>) => confirm({
    title: translate('apps.uninstallConfirmTitle', { name }),
    description: translate('marketDetail.agentUninstallBody', { name }),
    confirmLabel: translate('apps.uninstallAction'),
    onSuccess: () => uninstallAgentWithToast(name, uninstall, translate),
  });
}
