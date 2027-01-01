import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { observer } from 'mobx-react-lite';
import type { ResolvedTab, TabBarItemProps, TabCloseRequest, TabEntry, TabHandle, TabProvider, TabViewContext } from '@renderer/features/tabs/core/tab-provider';
import { createTabProvider } from '@renderer/features/tabs/core/tab-provider-registry';
import { registeredTabView } from '@renderer/features/tabs/core/tab-views';
import type { SessionTabContext } from '@renderer/features/tabs/core/session-tab-context';
import { GenericTabDragPreview, GenericTabItem } from '@renderer/features/tabs/tab-bar/generic-tab-item';
import { AgentStatusIndicator } from '@renderer/lib/components/agent-status-indicator';
import { MAX_SESSION_TITLE_LENGTH } from '@shared/core/sessions/sessions';
import { SessionAgentIcon } from '../session-agent-icon';
import { sessionRegistry } from '../stores/session-registry';
import { acpChatResources } from './acp-chat-resources';
import { confirmCloseSessionTab } from '../close-session-tab-flow';
import { AcpChatTabResource } from './acp-chat-tab-resource';
import { TAB_ICON_PX } from '@/lib/session/tabIcon';
import { useCallback, useContext } from 'react';
import { runInAction } from 'mobx';
import { SessionViewContext } from '../session-view-context';
import { bindCreationTitle } from '../creation-composer-motion';
import { openSessionDetails } from '../open-session-details';
import { LazySessionTabAvatar, LazySessionHeadingDetail } from '../session-conversation-card-lazy';
import { useSessionTabCommands } from '../view/session-actions';

interface AcpChatState {
  sessionId: string;
  projectId?: string;
}

interface AcpChatOpenArgs {
  sessionId: string;
  projectId?: string;
}

const AcpChatTabBarItem = observer(function AcpChatTabBarItem({
  tab,
  host,
  ctx,
}: TabBarItemProps<AcpChatTabResource>) {
  const store = tab.resource.store;
  const session = sessionRegistry
    .get(store.sessionId)
    ?.sessions.get(store.sessionId);
  const providerId = session?.data.providerId ?? '';
  const rawTitle = session?.data.title ?? '';
  const label = useShownAgentName({ name: session?.data.title ?? 'ACP Chat', agentType: session?.data.providerId, createdAt: session?.data.createdAt });
  // 会话的名字在这枚页签上,它的动作(置顶 / 重命名 / 重启 / 换展示 / 归档)就在它的右键里(#7052)。
  const page = useContext(SessionViewContext);
  const usageRef = useCapsuleHost(page?.usageHosts, store.sessionId);
  const summaryRef = useCapsuleHost(page?.summaryHosts, store.sessionId);
  const capsuleRef = useCallback((node: HTMLDivElement | null) => {
    if (node) return bindCreationTitle(store.sessionId, node);
  }, [store.sessionId]);
  const sessionCommands = useSessionTabCommands(store.sessionId, () => host.requestRename(tab.tabId));

  return (
    <GenericTabItem
      tab={tab}
      host={host}
      ctx={ctx}
      label={label}
      headingDetail={<LazySessionHeadingDetail sessionId={store.sessionId} />}
      preSlot={<SessionAgentIcon providerId={providerId} isAcp />}
      statusSlot={
        session ? (
          <AgentStatusIndicator status={session.indicatorStatus} detail={session.detail} disableTooltip />
        ) : undefined
      }
      kindCommands={
        sessionCommands.length > 0
          ? sessionCommands
          : [
              {
                id: 'session:rename',
                label: translateSessionMessage('session.rename'),
                group: 'edit',
                shortcut: 'session.rename',
                run: () => host.requestRename(tab.tabId),
              },
            ]
      }
      renameOnDoubleClick={!!session && !store.isTransient}
      renameValue={rawTitle}
      renameMaxLength={MAX_SESSION_TITLE_LENGTH}
      conversationMark={<LazySessionTabAvatar sessionId={store.sessionId} size={TAB_ICON_PX} />}
      capsuleRef={capsuleRef}
      capsuleHint={page?.summaryHosts && !store.isTransient && <span ref={summaryRef} />}
      capsuleEnd={page?.usageHosts && !store.isTransient && <span ref={usageRef} className="flex size-[14px] shrink-0 items-center" />}
      onDetails={sessionCommands.length > 0 ? () => openSessionDetails(ctx as SessionTabContext, store.sessionId) : undefined}
    />
  );
});

const AcpChatTabBarItemDragPreview = observer(function AcpChatTabBarItemDragPreview({
  tab,
}: {
  tab: ResolvedTab<AcpChatTabResource>;
}) {
  const store = tab.resource.store;
  const session = sessionRegistry
    .get(store.sessionId)
    ?.sessions.get(store.sessionId);
  const providerId = session?.data.providerId ?? '';
  const label = useShownAgentName({ name: session?.data.title ?? 'ACP Chat', agentType: session?.data.providerId, createdAt: session?.data.createdAt });

  return (
    <GenericTabDragPreview
      preSlot={<SessionAgentIcon providerId={providerId} isAcp />}
      label={label}
    />
  );
});

export const acpChatTabProvider: TabProvider<
  'acp-chat',
  AcpChatState,
  AcpChatTabResource,
  AcpChatOpenArgs
> = createTabProvider({
  kind: 'acp-chat',
  conversation: true,

  resourceKey: (s: AcpChatState) => s.sessionId,

  onBeforeOpen: (args: AcpChatOpenArgs): AcpChatState | null => {
    return { sessionId: args.sessionId, ...(args.projectId ? { projectId: args.projectId } : {}) };
  },

  initialize(
    entry: TabEntry<AcpChatState>,
    _handle: TabHandle,
    ctx: TabViewContext
  ): AcpChatTabResource {
    const sessionCtx = ctx as SessionTabContext;
    const manager = entry.state.projectId
      ? acpChatResources(entry.state.sessionId, entry.state.projectId)
      : acpChatResources(sessionCtx.sessionId, sessionCtx.projectId);
    const store = manager.acquire(entry.state.sessionId);
    return new AcpChatTabResource(store);
  },

  // 关掉这一块会话自己那枚,它还开着别的页签 → 问「会话和页签都关 / 只关会话」(spec session-page「页签」)。
  onBeforeClose: (entry: TabEntry<AcpChatState>, _resource: AcpChatTabResource, ctx: TabViewContext, request: TabCloseRequest) =>
    confirmCloseSessionTab(entry.state.sessionId, ctx, request),

  dispose(entry: TabEntry<AcpChatState>, _resource: AcpChatTabResource, ctx: TabViewContext): void {
    const sessionCtx = ctx as SessionTabContext;
    acpChatResources(entry.state.projectId ? entry.state.sessionId : sessionCtx.sessionId, entry.state.projectId ?? sessionCtx.projectId).release(entry.state.sessionId);
  },

  commands: {
    rename: {
      label: 'Rename',
      exec: (resource: AcpChatTabResource, name?: string) => {
        if (name) resource.rename(name);
      },
    },
  },

  TabBarItem: AcpChatTabBarItem,
  TabBarItemDragPreview: AcpChatTabBarItemDragPreview,
  TabContent: registeredTabView('acp-chat'),
});

function useCapsuleHost(hosts: Map<string, HTMLElement> | undefined, id: string) {
  return useCallback((node: HTMLSpanElement | null) => {
    if (!node || !hosts) return;
    runInAction(() => hosts.set(id, node));
    return () => runInAction(() => {
      if (hosts.get(id) === node) hosts.delete(id);
    });
  }, [hosts, id]);
}
