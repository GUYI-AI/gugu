import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, Bell, Bot, Clock, Ellipsis, FileText, Folder, GitFork, LayoutGrid, Search, Share2 } from '@/lib/icons';
import { mountAgentDetails, type PauseAction } from '@/lib/agentDetailsSlots';
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback';
import type { AgentSettingsTab } from '@/components/agentsettings/types';
import { Avatar } from '@/components/Avatar';
import { ChatAppsPicker } from '@/components/chat/ChatAppsPicker';
import { DetailsChip, DetailsGroupTitle, DetailsSegmented, DetailsHero, DetailsList, DetailsName, DetailsPage, DetailsRow, DetailsTile, DetailsTiles } from '@/components/details/DetailsParts';
import { DropdownMenu, MenuItem, MenuSearch, searchableMenuClassName, useMenuSearch } from '@/components/ui/Menu';
import { InlineNameInput } from '@/components/ui/InlineNameInput';
import { Popover } from '@/components/ui/Popover';
import { useShownAgentName } from '@/hooks/useShownAgentName';
import { useAvatarIdentity } from '@/lib/avatarIdentity';
import { agentChatOf, setChatRowNotificationLevel, useChatSummaries } from '@/lib/chatSummariesBridge';
import { isOwnedAgentPeer, useOwnedAgentEntries } from '@/lib/ownedAgentConversation';
import { UI_EVENTS } from '@/lib/uiEvents';
import { log } from '@renderer/utils/logger';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { openInWindow } from '@renderer/app/screen-layout-actions';
import { WORKSPACE_APP_KIND } from '@renderer/features/chats/chat-tabs/chat-panel-item';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { rowPinOf } from '@renderer/features/sidebar/row-pin';
import { sidebarPinMenuAction } from '@renderer/features/sidebar/sidebar-pin';
import { setPinnedToSidebar } from '@renderer/features/sidebar/sidebar-pin-actions';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { appState } from '@renderer/lib/stores/app-state';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { TabContentProps } from '../tabs/core/tab-provider';
import { LiveWindowDetailsCard } from '../live-window/LiveWindowDetailsCard';
import { openSessionInSessionWhenReady } from './open-session-in-session';
import type { SessionDetailsResource } from './session-details-tab';
import { useSessionViewContext, useWorkspaceViewModel } from './session-view-context';
import { useSessionDetailsPages } from './session-details-pages';
import { useAgentFolderChat, useSessionConversation } from '@/lib/sessionConversation';
import { sessionAgentBindings } from './stores/session-agent-bindings';
import { sessionRegistry } from './stores/session-registry';
import { useSessionTabCommands } from './view/session-actions';

export const TabContent = observer(function SessionDetailsTabContent({ host }: TabContentProps) {
  const tab = host.resolvedTabs.find((candidate) => candidate.kind === 'session-details' && candidate.isActive);
  const sessionId = tab ? (tab.resource as SessionDetailsResource).state.sessionId : null;
  return sessionId ? <SessionDetails key={sessionId} sessionId={sessionId} /> : null;
});

const tool = 'absolute top-1 rounded-lg p-2 text-[var(--muted-fg)] hover:bg-row-hover';

function DetailsMenu({ commands, sessionId, projectId, pinned, isPinnedToSidebar, agentId, pause }: {
  commands: ReturnType<typeof useSessionTabCommands>; sessionId: string; projectId: string; pinned: boolean;
  isPinnedToSidebar?: boolean; agentId?: string; pause: PauseAction | null;
}) {
  const { translate } = useSessionMessages();
  const { t } = useTranslation('agents');
  const command = (id: string) => commands.find((candidate) => candidate.id === `session:${id}`);
  const pin = rowPinOf(sessionId, {
    pinned,
    setPinned: (pinned) => void sessionRegistry.get(sessionId)?.setSessionPinned(sessionId, pinned),
  });
  const sidebarPin = sidebarPinMenuAction({ isPinnedToSidebar });
  const action = (id: string) => {
    const found = command(id);
    return found ? <MenuItem data-testid={`session-details-session:${id}`} danger={id === 'archive'}
      disabled={found.isEnabled ? !found.isEnabled() : false} onClick={() => void found.run()}>{found.label}</MenuItem> : null;
  };
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className={`${tool} right-0`} aria-label={translate('common.more')} data-testid="session-details-more"><Ellipsis size={20} /></DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        {command('pin') && <MenuItem onClick={() => pin.setPinned(!pin.pinned)}>{command('pin')?.label}</MenuItem>}
        {sidebarPin && command('sidebar-pin') && <MenuItem onClick={() => setPinnedToSidebar(projectId, sessionId, sidebarPin === 'pin')}>{command('sidebar-pin')?.label}</MenuItem>}
        {agentId && pause && pause.agentId === agentId && <MenuItem disabled={pause.busy} onClick={pause.change} title={pause.paused ? undefined : t('settings.profile.pauseHint')}>
          {t(pause.paused ? 'settings.profile.resume' : 'settings.profile.pause')}
        </MenuItem>}
        {action('reload')}{action('fork')}
        {agentId && <MenuItem onClick={() => void copyTextWithFeedback(agentId)}>{translate('details.copyAgentId')}</MenuItem>}
        {action('copy-id')}{action('archive')}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

function useDetailsHeader(agentId: string | undefined, ready: boolean, covered: boolean) {
  const visible = ready && !covered;
  const owned = agentId && isOwnedAgentPeer(agentId);
  const header = useRef<HTMLDivElement>(null);
  const [pause, setPause] = useState<PauseAction | null>(null);
  useEffect(() => {
    if (visible && owned && agentId && header.current) {
      return mountAgentDetails({ agentId, header: header.current, setPause });
    }
  }, [agentId, owned, visible]);
  return { owned, header, pause };
}

const SessionDetails = observer(function SessionDetails({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('agents');
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const view = useWorkspaceViewModel();
  const { windowId } = useScreenBlock();
  const store = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  const [editing, setEditing] = useState(false);
  const commands = useSessionTabCommands(sessionId, () => setEditing(true));
  // 置顶 of a standalone agent is its chat-list row's (rowPinOf): re-read when the chat list changes.
  useChatSummaries();
  useOwnedAgentEntries();
  const name = useShownAgentName({ name: store?.data.title ?? '', agentType: store?.data.providerId, createdAt: store?.data.createdAt });
  const agentId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
  const identity = useAvatarIdentity(agentId ?? '');
  const appsAnchor = useRef<HTMLButtonElement>(null);
  const [appsOpen, setAppsOpen] = useState(false);
  // 「设备与文件夹」: the agent's one folder (出生群,否则私聊); it and 「Webhook」 open as pages of their own over this one.
  const folderChat = useAgentFolderChat(sessionId);
  const privateChat = useSessionConversation(sessionId);
  const pages = useSessionDetailsPages({ folderChat, privateChat, agentId, agentName: name });
  const { owned, header, pause } = useDetailsHeader(agentId, !!store, !!pages.over);
  const open = (tab: AgentSettingsTab) => window.dispatchEvent(new CustomEvent(UI_EVENTS.openAgentSettings, { detail: { agentUserId: agentId, tab } }));
  if (!store) return null;
  if (pages.over) return pages.over;
  const children = [...sessionRegistry.allSessions()].filter(([, child]) => child.data.parentSessionId === sessionId);
  const openChild = ([id, child]: (typeof children)[number]) => {
    const target = { projectId: child.data.projectId, sessionId: id };
    appState.navigation.navigate('session', target);
    openSessionInSessionWhenReady(target);
  };
  const local = !machineRegistry.machineOf(projectId);
  const chat = agentId ? agentChatOf(agentId) : null;
  const avatar = <Avatar name={name} seed={agentId || sessionId} avatarUrl={identity?.avatar} isAgent size={64} />;
  return (
    <DetailsPage testId="session-details">
      <div className="relative">
        {owned && <button className={`${tool} left-0`} aria-label={t('settings.nav.share')} title={t('settings.nav.share')} onClick={() => open('share-act')}><Share2 size={18} /></button>}
        <DetailsMenu commands={commands} sessionId={sessionId} projectId={projectId} pinned={store.data.isPinned === true}
          isPinnedToSidebar={store.data.isPinnedToSidebar} agentId={owned ? agentId : undefined} pause={pause} />
      <DetailsHero
        avatar={owned ? <button aria-label={t('settings.nav.profile')} title={t('settings.nav.profile')} onClick={() => open('profile')}>{avatar}</button> : avatar}
        name={editing
          ? <InlineNameInput name={store.data.title ?? ''} onCommit={(next) => sessionRegistry.get(sessionId)!.renameSession(sessionId, next)} onClose={() => setEditing(false)} testId="session-details-name-input" className="w-full text-center leading-[22px]" />
          : <DetailsName name={name} onEdit={() => setEditing(true)} testId="session-details-name" />}
        sub={owned ? <div ref={header} /> : local ? <DetailsChip><span className="size-1.5 rounded-full bg-[var(--ok)]" />{translate('session.deviceLocal')}</DetailsChip> : null}
      />
      </div>
      <LiveWindowDetailsCard projectId={projectId} sessionId={sessionId} />
      <DetailsTiles>
        <DetailsTile icon={<Search />} label={translate('details.search')} testId="session-details-search"
          onClick={() => openGlobalSearch({ chips: [{ kind: 'in-task', taskId: sessionId, title: name }] })} />
        <DetailsTile icon={<Folder />} label={translate('workspace.files')} testId="session-details-files" onClick={() => view.paneLayout.openBeside(WORKSPACE_APP_KIND, {})} />
        <Popover.Root open={appsOpen} modal={false} onOpenChange={setAppsOpen}>
          <Popover.Trigger ref={appsAnchor} render={<DetailsTile icon={<LayoutGrid />} label={translate('details.apps')} testId="session-details-apps" />} />
          {appsOpen ? <ChatAppsPicker chatId={null} anchor={appsAnchor} onOpen={(app) => view.paneLayout.openBeside(app.kind, {})} onClose={() => setAppsOpen(false)} /> : null}
        </Popover.Root>
        {windowId ? null : <DetailsTile icon={<AppWindow />} label={translate('details.window')} testId="session-details-window" onClick={() => openInWindow({ kind: 'session', projectId, sessionId })} />}
      </DetailsTiles>
      <DetailsGroupTitle>{translate('details.session')}</DetailsGroupTitle>
      <DetailsList>
        {owned && <>
          <DetailsRow testId="session-details-model" icon={<Bot />} label={t('settings.nav.aiModel')} end={store.data.model} chevron onClick={() => open('aimodel')} />
          <DetailsRow testId="session-details-instructions" icon={<FileText />} label={t('settings.nav.instructions')} chevron onClick={() => open('instructions')} />
          <DetailsRow testId="session-details-tasks" icon={<Clock />} label={t('settings.nav.tasks')} chevron onClick={() => open('tasks')} />
        </>}
        {pages.rows}
        {children.length > 0 ? <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger nativeButton={false} render={<div />}>
            <DetailsRow icon={<GitFork />} label={translate('details.children')} testId="session-details-children" end={children.length} chevron onClick={() => undefined} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className={searchableMenuClassName}>
            <ChildRows entries={children.map((entry) => ({ entry, title: entry[1].data.title ?? entry[0] }))} onOpen={openChild} />
          </DropdownMenu.Content>
        </DropdownMenu.Root> : null}
        {chat ? <DetailsRow icon={<Bell />} label={translate('details.notifications')} testId="session-details-notifications"
          end={<DetailsSegmented value={chat.summary.notificationLevel} onChange={(level) => void setChatRowNotificationLevel(chat.chatId, level)
            .catch((error: unknown) => log.error('[session-details] notification level failed', { error: error instanceof Error ? error.message : String(error) }))}
            options={(['all', 'important', 'none'] as const).map((level) => ({ value: level, label: translate(`details.notify.${level}`) }))} />} /> : null}
      </DetailsList>
    </DetailsPage>
  );
});

/** A session's subtasks as menu rows, a search over them once they are many. */
function ChildRows<T extends [string, unknown]>({ entries, onOpen }: { entries: { entry: T; title: string }[]; onOpen: (entry: T) => void }) {
  const { search, shown } = useMenuSearch(entries, (row) => row.title);
  return <>
    {search ? <MenuSearch {...search} /> : null}
    {shown.map(({ entry, title }) => <MenuItem key={entry[0]} onClick={() => onOpen(entry)}>{title}</MenuItem>)}
  </>;
}
