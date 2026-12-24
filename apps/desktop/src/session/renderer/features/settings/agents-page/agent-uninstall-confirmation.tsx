import { useState } from 'react';
import { Ask } from '@/components/ui/Ask';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { uninstallAgentWithToast } from './uninstall-agent-with-toast';

type UninstallRequest = { name: string; uninstall: () => Promise<void> };

export function useAgentUninstallConfirmation() {
  const { translate } = useSessionMessages();
  const [request, setRequest] = useState<UninstallRequest | null>(null);
  const cancel = () => setRequest(null);

  const confirmation = request && (
    <Dialog open onOpenChange={(open) => { if (!open) cancel(); }}>
      <DialogContent className="sm:max-w-[400px]" data-testid="agent-uninstall-confirmation">
        <Ask
          title={<DialogTitle className="gg-askbox-title">{translate('apps.uninstallConfirmTitle', { name: request.name })}</DialogTitle>}
          actions={<>
            <Button onClick={cancel}>{translate('common.cancel')}</Button>
            <Button variant="danger" onClick={() => {
              cancel();
              uninstallAgentWithToast(request.name, request.uninstall, translate);
            }}>
              {translate('apps.uninstallAction')}
            </Button>
          </>}
        >
          <DialogDescription className="leading-[inherit]">{translate('marketDetail.agentUninstallBody', { name: request.name })}</DialogDescription>
        </Ask>
      </DialogContent>
    </Dialog>
  );

  return {
    confirmation,
    requestUninstall: (name: string, uninstall: UninstallRequest['uninstall']) => setRequest({ name, uninstall }),
  };
}
