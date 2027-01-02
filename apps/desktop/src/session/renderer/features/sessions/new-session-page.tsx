import type { ViewDefinition } from '@renderer/app/view-registry';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { observer } from 'mobx-react-lite';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useParams } from '@renderer/lib/layout/navigation-provider';
import { GroupWarning } from '@/components/usage/AgentCapacity';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AgentCreationBlock } from './agent-creation-block';
import { FirstScreenSurvey } from './first-screen/first-screen-survey';
import { useNewAccount } from '@/lib/ownedAgents';
import { useThisDeviceId } from '@/store/thisDevice';
import { useShellIdentity } from '@/lib/shellIdentity';
import { retiredAssistantIdOf } from '@gugu/core/shared/retiredAssistant';
import { platform } from '@/platform';
import { useDirectoryDevices, useLiveDeviceSessions } from '@renderer/lib/remote-sessions/session-directory';
import { listHasNoSessions } from '@renderer/features/sidebar/sidebar-one-list-empty-rule';
import { composerDrafts, NEW_SESSION_DRAFT_KEY } from './composer-drafts';

const NewAccountSurvey = observer(function NewAccountSurvey({ deviceId }: { deviceId?: string }) {
  const local = useThisDeviceId();
  const empty = listHasNoSessions(useDirectoryDevices(), useLiveDeviceSessions(), local, retiredAssistantIdOf(useShellIdentity()));
  const fresh = useNewAccount(Boolean(local) && (!deviceId || deviceId === local) && empty);
  if (!fresh || composerDrafts.forKey(NEW_SESSION_DRAFT_KEY).hasOwnInput) return null;
  return <div className="flex justify-center"><FirstScreenSurvey /></div>;
});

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
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <GroupWarning />
      {!agentSelection && platform.kind === 'electron' && <NewAccountSurvey deviceId={asked} />}
      <AgentCreationBlock
        key={asked ?? 'default'}
        testId="new-agent-creation"
        memoryKey={NEW_SESSION_DRAFT_KEY}
        draftKey={NEW_SESSION_DRAFT_KEY}
        title={translate('session.newTask')}
        lastUsedLabel={translate('session.lastUsed')}
        initialDeviceId={asked ?? undefined}
        composer={agentSelection ? { preferredProvider: agentSelection.agentId } : undefined}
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
