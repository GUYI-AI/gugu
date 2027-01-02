import type { ViewDefinition } from '@renderer/app/view-registry';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { observer } from 'mobx-react-lite';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useParams } from '@renderer/lib/layout/navigation-provider';
import { GroupWarning } from '@/components/usage/AgentCapacity';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AgentCreationBlock } from './agent-creation-block';
import { NEW_SESSION_DRAFT_KEY } from './composer-drafts';
import { FirstScreenSurvey } from './first-screen/first-screen-survey';
import { FirstScreenCards } from './first-screen/first-screen-cards';
import { reportFirstScreenStep, useFirstScreen } from './first-screen/use-first-screen';

type NewSessionPageProps = {
  agentSelection?: { agentId: string; deviceId?: string };
  onSessionCreated?: (result: { projectId: string; sessionId: string }) => void;
};

export const NewSessionPage = observer(function NewSessionPage({
  onSessionCreated,
  agentSelection,
}: NewSessionPageProps) {
  const { translate } = useSessionMessages();
  useEffect(() => remoteHostsStore.start(), []);
  // A computer asked for from elsewhere (Apps' agent and device, Settings' "new agent on this machine") opens the page
  // on it. One that arrives while the page is open starts it over on that computer; the words stay (drafts are keyed).
  const [asked, setAsked] = useState(() => {
    const pending = remoteHostsStore.takeNewSessionTarget();
    return agentSelection?.deviceId ?? pending?.deviceId;
  });
  const pendingTarget = remoteHostsStore.newSessionTarget;
  useEffect(() => {
    if (!pendingTarget) return;
    const target = remoteHostsStore.takeNewSessionTarget();
    if (target) setAsked(target.deviceId);
  }, [pendingTarget]);
  const first = useFirstScreen({ enabled: !agentSelection, draftKey: NEW_SESSION_DRAFT_KEY, askedDeviceId: asked ?? undefined });
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <GroupWarning />
      <AgentCreationBlock
        key={asked ?? 'default'}
        testId="new-agent-creation"
        memoryKey={NEW_SESSION_DRAFT_KEY}
        draftKey={NEW_SESSION_DRAFT_KEY}
        title={translate('session.newTask')}
        lastUsedLabel={translate('session.lastUsed')}
        initialDeviceId={asked ?? undefined}
        composer={agentSelection ? { preferredProvider: agentSelection.agentId } : undefined}
        intro={first === 'pending' ? first : first ? { title: first.title, hidden: first.hidden, body: (
          <div className="flex w-full min-w-0 flex-col items-center gap-3">
            <FirstScreenCards cards={first.cards} picking={first.picking} onPick={first.pick} />
            <FirstScreenSurvey />
          </div>
        ) } : undefined}
        onAskFolder={first && first !== 'pending' ? () => reportFirstScreenStep('folder') : undefined}
        onCreated={onSessionCreated}
      />
    </div>
  );
});

type NewSessionViewParams = { agentId?: string; deviceId?: string };

function NewSessionViewWrapper({ children }: { children: ReactNode } & NewSessionViewParams) {
  return <>{children}</>;
}

function NewSessionMainPanel(): ReactElement {
  const { params: { agentId, deviceId } } = useParams('new-session');
  return <NewSessionPage key={agentId} agentSelection={agentId ? { agentId, deviceId } : undefined} />;
}

export const newSessionView = {
  WrapView: NewSessionViewWrapper,
  TitlebarSlot: ShellTitlebar,
  MainPanel: NewSessionMainPanel,
  transientParams: ['agentId', 'deviceId'],
} satisfies ViewDefinition<NewSessionViewParams>;
