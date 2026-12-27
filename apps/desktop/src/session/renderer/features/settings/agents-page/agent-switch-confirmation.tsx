import { useState } from 'react';
import { Ask } from '@/components/ui/Ask';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { agentVersion } from './AgentSourceList';

export type SwitchRequest = {
  name: string;
  version: string | null | undefined;
  /** The command or path the person named (`namedProgram`), null when Gugu would take over from a copy found on this computer. */
  named: string | null;
};

/** 「安装并切换」先问一句:换过去会怎样。确认就是人的点选。 */
export function useAgentSwitchConfirmation() {
  const { translate } = useSessionMessages();
  const [request, setRequest] = useState<(SwitchRequest & { answer: (yes: boolean) => void }) | null>(null);
  const answer = (yes: boolean) => {
    request?.answer(yes);
    setRequest(null);
  };

  const confirmation = request && (
    <Dialog open onOpenChange={(open) => { if (!open) answer(false); }}>
      <DialogContent className="sm:max-w-[400px]" data-testid="agent-switch-confirmation">
        <Ask
          title={<DialogTitle className="gg-askbox-title">{translate('agentsPage.switchTitle', {
            program: [request.name, agentVersion(request.version)].filter(Boolean).join(' '),
          })}</DialogTitle>}
          actions={<>
            <Button onClick={() => answer(false)}>{translate('common.cancel')}</Button>
            <Button variant="primary" onClick={() => answer(true)}>{translate('agentsPage.installAndSwitch')}</Button>
          </>}
        >
          <DialogDescription className="leading-[inherit] break-words">
            {request.named ? translate('agentsPage.switchFromNamed', { program: request.named }) : translate('agentsPage.switchFromLocal')}
            <span className="mt-2 block">{translate('agentsPage.switchConsequence')}</span>
          </DialogDescription>
        </Ask>
      </DialogContent>
    </Dialog>
  );

  return {
    confirmation,
    confirmSwitch: (next: SwitchRequest) => new Promise<boolean>((resolve) => setRequest({ ...next, answer: resolve })),
  };
}
