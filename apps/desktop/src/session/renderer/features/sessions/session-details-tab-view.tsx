import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import '@/i18n/registerAgentsCatalog';
import { Archive, Bell, Copy, Ellipsis, GitFork, Pin, PanelLeft, RotateCcw } from '@/lib/icons';
import { AgentAvatarButton, AgentBio } from '@/components/agentsettings/AgentIdentity';
import { AgentPauseItem, ArchiveAgentItem, CopyAgentIdItem } from '@/components/agentsettings/AgentMenuItems';
import { createInstructionsNav, type InstructionsNav } from '@/components/agentsettings/instructionsNav';
import { Avatar } from '@/components/Avatar';
import { DetailsChip, DetailsSegmented, DetailsHero, DetailsList, DetailsName, DetailsPage, DetailsRow, DetailsSwitch } from '@/components/details/DetailsParts';
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/Menu';
import { InlineNameInput } from '@/components/ui/InlineNameInput';
import { useShownAgentName } from '@/hooks/useShownAgentName';
import { useAgentDetails, type AgentDetails } from '@/lib/agentDetailsBridge';
import { useAvatarIdentity } from '@/lib/avatarIdentity';
import { agentChatOf, setChatRowNotificationLevel, useChatSummaries } from '@/lib/chatSummariesBridge';
import { isOwnedAgentPeer, useOwnedAgentEntries } from '@/lib/ownedAgentConversation';
import { log } from '@renderer/utils/logger';
import { sidebarPinMenuAction } from '@renderer/features/sidebar/sidebar-pin';
import { setPinnedToSidebar } from '@renderer/features/sidebar/sidebar-pin-actions';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { TabContentProps } from '../tabs/core/tab-provider';
import { LiveWindowDetailsCard } from '../live-window/LiveWindowDetailsCard';
import { copySessionId } from './copy-session-id';
import { leaveSessionView } from './leave-session-view';
import type { SessionDetailsResource } from './session-details-tab';
import { useSessionViewContext } from './session-view-context';
import { PendingAgentFoldersRow } from './agent-folders-details';
import { useSessionDetailsPages } from './session-details-pages';
import { machineUnavailableLabel } from './machine-unavailable-label';
import { useAgentFolderChat, useSessionConversation } from '@/lib/sessionConversation';
import { sessionAgentBindings } from './stores/session-agent-bindings';
import { sessionRegistry } from './stores/session-registry';
import { useSessionTabCommands } from './view/session-actions';

export const TabContent = observer(function SessionDetailsTabContent({ host }: TabContentProps) {
  const tab = host.resolvedTabs.find((candidate) => candidate.kind === 'session-details' && candidate.isActive);
  const sessionId = tab ? (tab.resource as SessionDetailsResource).state.sessionId : null;
  return sessionId ? <SessionDetails key={sessionId} sessionId={sessionId} instructions={(tab!.resource as SessionDetailsResource).instructions} /> : null;
});

/**
 * 这条会话的智能体的「详情」(设计稿「资料页并入详情页」):头像、名字、简介都在原地改,右上角是暂停、复制、归档那一张菜单,
 * 下面是「指令」「所在的群」等点开换页的行和几个开关。不是我的智能体就没有改它的那几样。
 */
export const SessionDetails = observer(function SessionDetails({ sessionId, instructions }: {
  sessionId: string;
  /** The tab's own, so closing it can ask about unsaved 指令; the column beside a machine that is away has no tab. */
  instructions?: InstructionsNav;
}) {
  const [ownInstructions] = useState(createInstructionsNav);
  const agentId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
  useOwnedAgentEntries();
  const owned = isOwnedAgentPeer(agentId);
  const agent = useAgentDetails(owned ? agentId : undefined);
  const store = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  // My agent's own things need only the agent: they are here whether or not its session is loaded.
  if (!store && !owned) return null;
  return <AgentDetailsBody sessionId={sessionId} agentId={agentId} owned={owned} agent={agent} instructions={instructions ?? ownInstructions} />;
});

const AgentDetailsBody = observer(function AgentDetailsBody({ sessionId, agentId, owned, agent, instructions }: {
  sessionId: string; agentId: string | undefined; owned: boolean; agent: AgentDetails | undefined; instructions: InstructionsNav;
}) {
  const store = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  const [editing, setEditing] = useState(false);
  const commands = useSessionTabCommands(sessionId, () => setEditing(true));
  // 置顶 of a standalone agent is its chat-list row's (rowPinOf): re-read when the chat list changes.
  useChatSummaries();
  const sessionName = useShownAgentName({ name: store?.data.title ?? '', agentType: store?.data.providerId, createdAt: store?.data.createdAt });
  const { projectId, settingsHosts } = useSessionViewContext();
  // My agent with its machine away, or no session loaded: its name is the account's, read and changed there.
  const away = !store || (owned && machineUnavailableLabel(projectId) !== null);
  const name = away ? agent?.name ?? sessionName : sessionName;
  // 「设备与文件夹」: the agent's one folder (出生群,否则私聊); it and 「Webhook」 open as pages of their own over this one.
  // A new agent can already have its chat-list row before the device directory
  // publishes the chat id. Only a known standalone root can use that DM for files.
  const directoryFolder = useAgentFolderChat(sessionId);
  const privateChat = useSessionConversation(sessionId) ?? (agentId ? agentChatOf(agentId)?.chatId : null) ?? null;
  const data = store?.data;
  const folderChat = directoryFolder ?? data?.bornInChatId
    ?? (data?.bornInChatId === null && !data.parentSessionId ? privateChat : null);
  // 指令 and 所在的群 change the agent: not offered while there is nothing of it to draw (being read, or just archived).
  const pages = useSessionDetailsPages({ sessionId, folderChat, privateChat, agentId, agentName: name, owned: owned && agent !== undefined, groups: agent?.groups, instructions });
  const attachSettings = useCallback((node: HTMLDivElement | null) => {
    if (!node || !settingsHosts) return;
    runInAction(() => settingsHosts.set(sessionId, node));
    return () => runInAction(() => {
      if (settingsHosts.get(sessionId) === node) settingsHosts.delete(sessionId);
    });
  }, [settingsHosts, sessionId]);
  if (pages.over) return pages.over;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <DetailsMenu sessionId={sessionId} agentId={owned ? agentId : undefined} agent={agent} loaded={!away} commands={commands} />
      <DetailsPage testId="session-details">
        <DetailsIdentity sessionId={sessionId} agentId={agentId} owned={owned} agent={agent} name={name} away={away} editing={editing} onEditing={setEditing} />
        {store ? <LiveWindowDetailsCard projectId={projectId} sessionId={sessionId} /> : null}
        <DetailsList>
          <div className="agent-detail-settings" data-testid="session-settings-host" ref={attachSettings} />
          {!folderChat && data?.startupOrigin === 'session-page' ? <PendingAgentFoldersRow /> : null}
          {pages.rows}
          <DetailsPreferences sessionId={sessionId} agentId={agentId} commands={commands} />
        </DetailsList>
      </DetailsPage>
    </div>
  );
});

/** The head: picture, name and bio, each changed where it stands for an agent of mine. */
const DetailsIdentity = observer(function DetailsIdentity({ sessionId, agentId, owned, agent, name, away, editing, onEditing }: {
  sessionId: string; agentId: string | undefined; owned: boolean; agent: AgentDetails | undefined;
  name: string; away: boolean; editing: boolean; onEditing: (editing: boolean) => void;
}) {
  const { projectId } = useSessionViewContext();
  const store = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  const identity = useAvatarIdentity(agentId ?? '');
  const avatar = agent ? agent.avatar : identity?.avatar ?? null;
  const { translate } = useSessionMessages();
  const { t } = useTranslation('agents');
  const local = store && !machineRegistry.machineOf(projectId);
  // An agent of someone else's is not renamed or re-described here.
  const editable = !agentId || owned;
  const commitName = async (next: string) => { await (away ? agent?.rename(next) : sessionRegistry.get(sessionId)!.renameSession(sessionId, next)); };
  return (
    <DetailsHero
      avatar={owned && agent && agentId
        ? <AgentAvatarButton agentId={agentId} name={name} avatar={avatar} size={64} onPick={agent.changePicture} />
        : <Avatar name={name} seed={agentId || sessionId} avatarUrl={avatar} isAgent size={64} />}
      name={<div className="flex min-w-0 items-center gap-[6px]">
        {editing
          ? <InlineNameInput name={away ? name : store!.data.title ?? ''} onCommit={commitName} onClose={() => onEditing(false)} testId="session-details-name-input" className="w-full text-center leading-[22px]" />
          : <DetailsName name={name} onEdit={editable ? () => onEditing(true) : undefined} testId="session-details-name" />}
        {local && <span data-testid="session-details-local" className="flex shrink-0 font-normal">
          <DetailsChip><span className={`size-1.5 rounded-full ${agent?.paused ? 'bg-[var(--faint-fg)]' : 'bg-[var(--ok)]'}`} />{translate('session.deviceLocal')}</DetailsChip>
        </span>}
      </div>}
      sub={agent && <div className="flex w-full min-w-0 flex-col items-center gap-[6px]">
        <AgentBio bio={agent.bio} onSave={agent.saveBio} />
        {agent.paused && <span data-testid="session-details-paused">{t('details.pausedNote')}</span>}
      </div>}
    />
  );
});

/** A standalone conversation already has its own sidebar row. */
const DetailsPreferences = observer(function DetailsPreferences({ sessionId, agentId, commands }: {
  sessionId: string; agentId: string | undefined; commands: ReturnType<typeof useSessionTabCommands>;
}) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const store = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  const chat = agentId ? agentChatOf(agentId) : null;
  const command = (id: string) => commands.some((candidate) => candidate.id === `session:${id}`);
  const sidebarPin = !chat && store ? sidebarPinMenuAction({ isPinnedToSidebar: store.data.isPinnedToSidebar }) : null;
  return (
    <>
      {chat ? <DetailsRow icon={<Bell />} label={translate('details.notifications')} testId="session-details-notifications"
        end={<DetailsSegmented value={chat.summary.notificationLevel} onChange={(level) => void setChatRowNotificationLevel(chat.chatId, level)
          .catch((error: unknown) => log.error('[session-details] notification level failed', { error: error instanceof Error ? error.message : String(error) }))}
          options={(['all', 'important', 'none'] as const).map((level) => ({ value: level, label: translate(`details.notify.${level}`) }))} />} /> : null}
      {sidebarPin && command('sidebar-pin') ? <DetailsRow icon={<PanelLeft />} label={translate('details.pinToSidebar')} testId="session-details-sidebar-pin"
        end={<DetailsSwitch on={sidebarPin === 'unpin'} onChange={(on) => setPinnedToSidebar(projectId, sessionId, on)} label={translate('details.pinToSidebar')} />}
        onClick={() => setPinnedToSidebar(projectId, sessionId, sidebarPin === 'pin')} /> : null}
    </>
  );
});

/** The page's ⋯: the session's own commands around what belongs to the agent (pause, its id, archiving). */
function DetailsMenu({ sessionId, agentId, agent, loaded, commands }: {
  sessionId: string;
  /** My agent's id; undefined for anyone else's. */
  agentId: string | undefined; agent: AgentDetails | undefined; loaded: boolean; commands: ReturnType<typeof useSessionTabCommands>;
}) {
  const { translate } = useSessionMessages();
  const item = (id: string, icon: React.ReactNode, danger?: boolean) => {
    const found = commands.find((candidate) => candidate.id === `session:${id}`);
    return found ? <MenuItem key={id} icon={icon} danger={danger} data-testid={`session-details-session:${id}`}
      disabled={found.isEnabled ? !found.isEnabled() : false} onClick={() => void found.run()}>{found.label}</MenuItem> : null;
  };
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<button type="button" aria-label={translate('details.more')} data-testid="session-details-more"
        className="absolute end-[18px] top-3 z-10 grid size-8 cursor-pointer place-items-center rounded-lg text-[var(--muted-fg)] hover:bg-row-hover hover:text-[var(--fg)] data-popup-open:bg-row-hover data-popup-open:text-[var(--fg)]" />}>
        <Ellipsis size={20} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        {item('pin', <Pin size={16} />)}
        {item('reload', <RotateCcw size={16} />)}
        {agent ? <AgentPauseItem agent={agent} testId="session-details-pause" /> : null}
        {item('fork', <GitFork size={16} />)}
        <MenuSeparator />
        {agentId ? <CopyAgentIdItem agentId={agentId} testId="session-details-copy-agent-id" /> : null}
        {loaded ? item('copy-id', <Copy size={16} />)
          : <MenuItem icon={<Copy size={16} />} data-testid="session-details-session:copy-id" onClick={() => void copySessionId(sessionId)}>{translate('sidebar.copySessionId')}</MenuItem>}
        <MenuSeparator />
        {/* With no session loaded or its machine away the tab command cannot archive: it is done as from the contacts list. */}
        {loaded ? item('archive', <Archive size={16} />, true)
          : agent ? <ArchiveAgentItem agent={agent} testId="session-details-session:archive" onArchived={() => leaveSessionView(sessionId)} /> : null}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
