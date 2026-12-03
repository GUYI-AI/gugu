import { Archive, Pin, PinOff } from '@/lib/icons'
import React from 'react';
import { Avatar } from '@/components/Avatar';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { AgentStatusGlyph } from '@renderer/lib/components/agent-status-indicator';
import { presentationAttention, type AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation';
import { ContextMenu } from '@/components/ui/Menu';
import { RelativeTime } from '@renderer/lib/ui/relative-time';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import {
  SidebarMenuAction,
  SidebarMenuRow,
  sidebarRowActionsSlotClass,
  sidebarRowHoverActionsClass,
  sidebarRowRestActionsClass,
} from './sidebar-primitives';
import { sidebarRowInsetPx } from './sidebar-row-metrics';
import { SidebarRowQuickAction } from './sidebar-row-quick-action';
import { SidebarTwistyLane } from './sidebar-twisty';
import type { SidebarJoin } from '@/lib/sidebarJoinedGroups';
import { SidebarSessionTitle } from './sidebar-session-title';
import { SidebarScheduleHoverMark, SidebarScheduleMark } from './sidebar-schedule-badge';
import type { SessionpageScheduleDigest } from '@gugu/session-core/session-record/contract';
import { SidebarSessionBranchCount } from './sidebar-session-branch-view';
import type { SessionBranchSummary } from './sidebar-session-branch';

// 侧栏一行会话的**外观**。本机会话(sidebar-session-item)与别的机器上的会话
// (#6264,sidebar-remote-conversation-item)共用这一份 —— 行长得一模一样,只有数据来源和动作落点不同。
// ❌ 给远端另抄一份行:两份迟早分叉(行高、浮层底色、命中区这些都是 owner 逐条实机校过的)。

type SessionRowQuickActions = {
  isPinned: boolean;
  onSetPinned: (pinned: boolean) => void;
  archiveLabel: string;
  onArchive: () => void;
};

type SessionRowShellProps = {
  rowRef?: React.Ref<HTMLDivElement>;
  sessionId: string;
  /** 'tree' nests under a project; 'section' rows (Pinned / Tasks) sit flush left. */
  rowVariant: 'tree' | 'section';
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  treeSummary?: SessionBranchSummary;
  onToggle?: () => void;
  title: string;
  /** 跑这条会话的 harness;拿不到就整个不渲染(不留占位方块)。 */
  harness: { id: string; name: string } | null;
  /**
   * #2548 内层侧栏:行首那一格画这个 agent 自己的头像(同聊天列表那只 Avatar,行首那一格的尺寸),顶替 harness 标;
   * harness 名仍在 hover 上。null / 缺席 = 照旧画 harness 标。
   */
  agent?: { userId: string; name: string; avatarUrl: string | null } | null;
  /** 标题前的小图标(fork 谱系 / 扩展发起),hover 才出文字。 */
  badges?: React.ReactNode;
  /** The canonical presentation; this shell never derives running state. */
  presentation: AgentStatusPresentation | null;
  /**
   * #6206 没有状态源(终端腿 + 这一家 hooks 为 none)的会话:宿主不陈述任何一态 ⇒ 行上如实说「状态不可用」。
   * 只在 status 为 null 时由调用方给:provider 阻塞等确定事实写出的状态照常优先。
   */
  statusUnavailable?: boolean;
  lastInteractedAt: string | null | undefined;
  /**
   * 它给自己排的定时(#7221)。行尾那一格:没有别的状态标志时(空闲)盖掉那个时间,有就让位(owner 10-19 C)。
   * null / 缺席 = 没有。
   */
  schedule?: SessionpageScheduleDigest | null;
  doneUnread: boolean;
  isActive: boolean;
  isCursor: boolean;
  isPendingArchive: boolean;
  /** 行尾 hover 浮出的「置顶 / 归档」;null = 这一行此刻做不了(机器离线),整层不出。 */
  quickActions: SessionRowQuickActions | null;
  /** 点不开的行灰掉(机器离线 / 记录读不了);`disabledReason` 放进 title。 */
  disabled?: boolean;
  disabledReason?: string;
  /** ⌘ / Ctrl 点 = 并排打开(spec session-page「一屏几块」);键盘 Enter 不带它。 */
  onOpen: (options?: { beside?: boolean }) => void;
  /** 行上额外的属性(拖成 @、身份卡指针事件……),原样挂到行上。 */
  rowProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean; 'data-row-hover-trigger'?: string };
  /** 挂在行后面、同一个右键触发区里的东西(身份卡)。 */
  after?: React.ReactNode;
  /** 右键菜单的条目;没有就不出菜单。 */
  menu?: React.ReactNode;
  /** 拼在一屏的一组里:这一行是框的哪一段(spec session-page「拼在一屏的几块是一组」)。 */
  join?: SidebarJoin;
};

export function SessionRowShell({
  rowRef,
  sessionId,
  rowVariant,
  depth,
  hasChildren,
  expanded,
  treeSummary,
  onToggle,
  title,
  harness,
  agent = null,
  badges,
  presentation,
  statusUnavailable = false,
  lastInteractedAt,
  schedule = null,
  doneUnread,
  isActive,
  isCursor,
  isPendingArchive,
  quickActions,
  disabled = false,
  disabledReason,
  onOpen,
  rowProps,
  after,
  menu,
  join,
}: SessionRowShellProps) {
  const { translate } = useSessionMessages();

  // @@@sidebar-ink-tiers: unread completion raises weight, disabled rows use passive ink.
  // @@@no-turn-ownership: individual turn origin never marks this row unread.
  // #4307 used turn origin for the marker. The owner reverted it on 12-01 (#4332).
  // @@@done-unread Idle plus unseen completion uses weight and timestamp ink only. ❌ No dot:
  // only turn completion writes unseen, so startup and exit do not look like unread work.
  const restSchedule = scheduleForQuietRow(schedule, presentation, statusUnavailable);
  const titleClass = cn(
    'text-left',
    disabled ? 'text-foreground-passive' : 'text-foreground',
    doneUnread && 'font-[var(--font-weight-semibold)]',
  );

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <SidebarMenuRow
          ref={rowRef}
          className="group/row flex h-8 items-center justify-between gap-1 pr-1"
          style={{ paddingInlineStart: `${sidebarRowInsetPx(rowVariant, depth)}px` }}
          isActive={isActive}
          isCursor={isCursor}
          isPendingArchive={isPendingArchive}
          data-session-id={sessionId}
          data-depth={depth}
          data-join={join?.pos}
          data-join-on={join?.onScreen || undefined}
          data-agent-tone={presentation?.tone}
          data-disabled={disabled || undefined}
          aria-disabled={disabled || undefined}
          title={disabled ? disabledReason : undefined}
          tabIndex={0}
          role="treeitem"
          aria-expanded={hasChildren ? expanded : undefined}
          {...rowProps}
          onClick={(event) => onOpen({ beside: event.metaKey || event.ctrlKey })}
          onKeyDown={(e) => {
            // Arrow keys are owned by the session navigation listener, which walks the whole chain.
            // The per-row nextElementSibling walk that used to live here could never work: the row
            // is wrapped by ContextMenu.Trigger (so it has no sibling) and the list is virtualised
            // (so off-screen rows have no node to focus).
            if (e.key === 'Enter') onOpen();
          }}
        >
          {/* 折叠箭头的车道 —— 与项目行同一个原语、同一条车道,两条纪律都写在 sidebar-twisty.tsx。 */}
          <SidebarTwistyLane
            alwaysVisible={treeSummary !== undefined}
            expanded={expanded}
            label={translate(expanded ? 'sidebar.collapseChildSessions' : 'sidebar.expandChildSessions')}
            onToggle={hasChildren ? () => onToggle?.() : undefined}
          />
          <SidebarMenuAction
            aria-label={translate('sidebar.openConversation', { title })}
            className="gap-1.5 overflow-hidden"
            allowNativeDrag
          >
            {renderLeadingIdentity(agent, harness, disabled)}
            {badges}
            <SidebarSessionTitle title={title} className={titleClass} />
          </SidebarMenuAction>
          {treeSummary && treeSummary.total > 0 ? <SidebarSessionBranchCount summary={treeSummary} expanded={expanded} onToggle={onToggle} /> : null}
          {/* @@@5642: action buttons appear on hover or on their own keyboard focus. Keep their separate hit targets. */}
          <span data-row-hover-actions className={sidebarRowActionsSlotClass}>
            {quickActions ? <span className={sidebarRowHoverActionsClass}>
              {restSchedule ? <SidebarScheduleHoverMark digest={restSchedule} /> : null}
              <SidebarRowQuickAction
                label={translate(quickActions.isPinned ? 'session.unpinTask' : 'session.pinTask')}
                tooltip={translate(quickActions.isPinned ? 'session.unpin' : 'session.pinTask')}
                onClick={() => quickActions.onSetPinned(!quickActions.isPinned)}
              >
                {quickActions.isPinned ? <PinOff /> : <Pin />}
              </SidebarRowQuickAction>
              <SidebarRowQuickAction label={quickActions.archiveLabel} onClick={quickActions.onArchive}>
                <Archive />
              </SidebarRowQuickAction>
            </span> : null}
            {renderRestActions({ presentation, statusUnavailable, restSchedule, lastInteractedAt, doneUnread, translate })}
          </span>
        </SidebarMenuRow>
        {after}
      </ContextMenu.Trigger>
      {menu ? <ContextMenu.Content>{menu}</ContextMenu.Content> : null}
    </ContextMenu.Root>
  );
}

type SessionRowTranslate = ReturnType<typeof useSessionMessages>['translate'];

function renderLeadingIdentity(agent: SessionRowShellProps['agent'], harness: SessionRowShellProps['harness'], disabled: boolean) {
  const className = cn('flex shrink-0 items-center', disabled && 'opacity-60');
  const avatar = agent ? <span className={className} data-row-agent-avatar={agent.userId}>
    <Avatar name={agent.name} avatarUrl={agent.avatarUrl} seed={agent.userId} size={14} isAgent />
  </span> : null;
  return harness ? <Tooltip>
    <TooltipTrigger render={avatar ?? <span className={className}><AgentIcon id={harness.id} size={14} /></span>} />
    <TooltipContent className="whitespace-nowrap">{harness.name}</TooltipContent>
  </Tooltip> : avatar;
}

function scheduleForQuietRow(schedule: SessionpageScheduleDigest | null, presentation: AgentStatusPresentation | null, unavailable: boolean) {
  // The clock replaces time only when there is a future schedule and no status marker.
  return schedule?.nextAt != null && presentationAttention(presentation) === null && !unavailable
    && presentation?.tone !== 'running' && presentation?.tone !== 'parked' ? schedule : null;
}

function renderRestActions({
  presentation, statusUnavailable, restSchedule, lastInteractedAt, doneUnread, translate,
}: Pick<SessionRowShellProps, 'presentation' | 'lastInteractedAt' | 'doneUnread'> & {
  statusUnavailable: boolean;
  restSchedule: SessionpageScheduleDigest | null;
  translate: SessionRowTranslate;
}) {
  let marker = presentation && (presentationAttention(presentation)
    || (!statusUnavailable && (presentation.tone === 'running' || presentation.tone === 'parked')))
    ? <AgentStatusGlyph presentation={presentation} label={translate(`agentStatus.${presentation.label}`)} /> : null;
  if (!marker && statusUnavailable) {
    const label = translate('sidebar.statusUnavailable');
    marker = <span className="size-2 rounded-full border border-foreground-passive"
      aria-label={label} title={label} data-status-unavailable />;
  }
  return (
    <span className={sidebarRowRestActionsClass}>
      {marker ? <span className="flex size-5 items-center justify-center">{marker}</span>
      : restSchedule ? (
        <SidebarScheduleMark digest={restSchedule} emphasized={doneUnread} />
      ) : lastInteractedAt ? (
        <RelativeTime
          value={lastInteractedAt}
          className={cn(
            'font-sans text-xs tabular-nums',
            doneUnread ? 'text-foreground-muted' : 'text-foreground-passive',
          )}
          compact
        />
      ) : null}
    </span>
  );
}
