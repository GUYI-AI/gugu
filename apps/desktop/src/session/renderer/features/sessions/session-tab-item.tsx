import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { observer } from 'mobx-react-lite';
import type { TabBarItemProps, ResolvedTab } from '@renderer/features/tabs/core/tab-provider';
import {
  GenericTabDragPreview,
  GenericTabItem,
} from '@renderer/features/tabs/tab-bar/generic-tab-item';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { AgentStatusIndicator } from '@renderer/lib/components/agent-status-indicator';
import { MAX_SESSION_TITLE_LENGTH } from '@shared/core/sessions/sessions';
import type { SessionTabResource } from './session-tab-resource';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { TAB_ICON_PX } from '@/lib/session/tabIcon';
import { LazySessionConversationCard, LazySessionTabAvatar, LazySessionHeadingDetail } from './session-conversation-card-lazy';
import type { SessionTabContext } from '@renderer/features/tabs/core/session-tab-context';
import { useSessionTabCommands } from './view/session-actions';

export const SessionTabBarItem = observer(function SessionTabBarItem({
  tab,
  host,
  ctx,
}: TabBarItemProps<SessionTabResource>) {
  const { translate } = useSessionMessages();
  const store = tab.resource.store;
  const title = useShownAgentName({ name: store?.data.title ?? translate('chat.loading'), agentType: store?.data.providerId, createdAt: store?.data.createdAt });
  const rawTitle = store?.data.title ?? '';
  // 会话的名字在这枚页签上,它的动作(置顶 / 重命名 / 重启 / 换展示 / 归档)就在它的右键里(#7052)。
  const sessionCommands = useSessionTabCommands(tab.resource.sessionId, () => host.requestRename(tab.tabId));

  return (
    <GenericTabItem
      tab={tab}
      host={host}
      ctx={ctx}
      label={title}
      headingDetail={<LazySessionHeadingDetail sessionId={tab.resource.sessionId} />}
      preSlot={store ? <AgentIcon id={store.data.providerId} size={16} /> : undefined}
      statusSlot={
        store ? <AgentStatusIndicator status={store.indicatorStatus} detail={store.detail} disableTooltip /> : undefined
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
      renameOnDoubleClick={!!store}
      renameValue={rawTitle}
      renameMaxLength={MAX_SESSION_TITLE_LENGTH}
      conversationMark={<LazySessionTabAvatar sessionId={tab.resource.sessionId} size={TAB_ICON_PX} />}
      card={sessionCommands.length > 0 ? (close) => <LazySessionConversationCard page={ctx as SessionTabContext} surface="tui" sessionId={tab.resource.sessionId} commands={sessionCommands} onClose={close} /> : undefined}
    />
  );
});

export const SessionTabBarItemDragPreview = observer(
  function SessionTabBarItemDragPreview({
    tab,
  }: {
    tab: ResolvedTab<SessionTabResource>;
  }) {
    const { translate } = useSessionMessages();
    const store = tab.resource.store;
    const label = useShownAgentName({ name: store?.data.title ?? translate('chat.loading'), agentType: store?.data.providerId, createdAt: store?.data.createdAt });
    return (
      <GenericTabDragPreview
        preSlot={
          store?.data.providerId ? (
            <AgentIcon id={store.data.providerId} size={16} className="shrink-0" />
          ) : undefined
        }
        label={label}
      />
    );
  }
);
