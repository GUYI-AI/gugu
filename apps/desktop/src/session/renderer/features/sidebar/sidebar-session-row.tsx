import { IdentityDetailSlot } from '@/components/IdentityDetailSlot';
import { ChevronRight, Pin, PinOff } from '@/lib/icons'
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
import { SidebarSessionTitle } from './sidebar-session-title';
import { SidebarScheduleMark, useScheduleLines } from './sidebar-schedule-badge';
import type { SessionpageScheduleDigest } from '@gugu/session-core/session-record/contract';
import type { SessionBranchSummary } from './sidebar-session-branch';

// 侧栏一行会话的**外观**。本机会话(sidebar-session-item)与别的机器上的会话
// (#6264,sidebar-remote-conversation-item)共用这一份 —— 行长得一模一样,只有数据来源和动作落点不同。
// ❌ 给远端另抄一份行:两份迟早分叉(行高、浮层底色、命中区这些都是 owner 逐条实机校过的)。

/** One hover button of the row: its name (aria-label and tooltip), its icon, what it does. */
type SessionRowQuickAction = { label: string; icon: React.ReactNode; onClick: () => void };

type SessionRowQuickActions = {
  /** Before 置顶: going to the group my agent from another group lives in (「其他群加入」). */
  lead?: SessionRowQuickAction;
  isPinned: boolean;
  onSetPinned: (pinned: boolean) => void;
  /** After 置顶: how the row ends — archive, or taking my agent from another group out of this one. */
  end: SessionRowQuickAction;
};

type SessionRowShellProps = {
  rowRef?: React.Ref<HTMLDivElement>;
  sessionId: string;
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
  rowProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean; 'data-row-hover-trigger'?: string; 'data-project-id'?: string };
  /** 挂在行后面、同一个右键触发区里的东西(身份卡)。 */
  after?: React.ReactNode;
  /** 右键菜单的条目;没有就不出菜单。 */
  menu?: React.ReactNode;
};

export function SessionRowShell({
  rowRef,
  sessionId,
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
}: SessionRowShellProps) {
  const { translate } = useSessionMessages();

  // @@@sidebar-ink-tiers: unread completion raises weight, disabled rows use passive ink.
  // @@@no-turn-ownership: individual turn origin never marks this row unread.
  // #4307 used turn origin for the marker. The owner reverted it on 12-01 (#4332).
  // @@@done-unread Idle plus unseen completion uses weight and timestamp ink only. ❌ No dot:
  // only turn completion writes unseen, so startup and exit do not look like unread work.
  const restSchedule = scheduleForQuietRow(schedule, presentation, statusUnavailable);
  const scheduleLines = useScheduleLines(restSchedule);
  const mark = rowMark({ presentation, statusUnavailable, restSchedule, scheduleLines, treeSummary, expanded, doneUnread, translate });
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
          style={{ paddingInlineStart: `${sidebarRowInsetPx(depth)}px` }}
          isActive={isActive}
          isCursor={isCursor}
          isPendingArchive={isPendingArchive}
          data-session-id={sessionId}
          data-depth={depth}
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
            // Enter on a control inside the row (the chevron, pin, archive) is that control's, ❌ also opening the row.
            if (e.key === 'Enter' && e.target === e.currentTarget) onOpen();
          }}
        >
          {/* @@@face-is-the-twisty — the face's cell is the row's only leading cell. A row with sub-agents shows its
              chevron there while the pointer is on the row or the keyboard is on it (the row or its chevron); at rest
              the cell is the face, so the name has the width a separate chevron lane took. ❌ Plain focus: a click leaves
              focus on the chevron, and the face stayed a chevron after the pointer left. ❌ The nav cursor: it is the
              open conversation, so the open row's face was a chevron for as long as it stayed open. */}
          <LeadingCell
            agent={agent}
            harness={harness}
            disabled={disabled}
            expanded={expanded}
            onToggle={hasChildren ? onToggle : undefined}
            label={translate(expanded ? 'sidebar.collapseChildSessions' : 'sidebar.expandChildSessions')}
          />
          <SidebarMenuAction
            aria-label={translate('sidebar.openConversation', { title })}
            className="gap-1.5 overflow-hidden"
            allowNativeDrag
          >
            {badges}
            <RowTitle agent={agent} title={title} className={titleClass} />
          </SidebarMenuAction>
          {/* @@@5642: action buttons appear on hover or on their own keyboard focus. Keep their separate hit targets. */}
          <span data-row-hover-actions className={sidebarRowActionsSlotClass}>
            {quickActions ? <span className={sidebarRowHoverActionsClass}>
              {mark.lines.length > 0 ? <RowMarkTip mark={mark} /> : null}
              {quickActions.lead ? (
                <SidebarRowQuickAction label={quickActions.lead.label} onClick={quickActions.lead.onClick}>{quickActions.lead.icon}</SidebarRowQuickAction>
              ) : null}
              <SidebarRowQuickAction
                label={translate(quickActions.isPinned ? 'session.unpinTask' : 'session.pinTask')}
                tooltip={translate(quickActions.isPinned ? 'session.unpin' : 'session.pinTask')}
                onClick={() => quickActions.onSetPinned(!quickActions.isPinned)}
              >
                {quickActions.isPinned ? <PinOff /> : <Pin />}
              </SidebarRowQuickAction>
              <SidebarRowQuickAction label={quickActions.end.label} onClick={quickActions.end.onClick}>{quickActions.end.icon}</SidebarRowQuickAction>
            </span> : null}
            <span className={sidebarRowRestActionsClass}>
              {mark.glyph ?? (lastInteractedAt ? (
                <RelativeTime
                  value={lastInteractedAt}
                  className={cn('font-sans text-xs tabular-nums', doneUnread ? 'text-foreground-muted' : 'text-foreground-passive')}
                  compact
                />
              ) : null)}
            </span>
          </span>
        </SidebarMenuRow>
        {after}
      </ContextMenu.Trigger>
      {menu ? <ContextMenu.Content>{menu}</ContextMenu.Content> : null}
    </ContextMenu.Root>
  );
}

type SessionRowTranslate = ReturnType<typeof useSessionMessages>['translate'];

function RowTitle({ agent, title, className }: Pick<SessionRowShellProps, 'agent' | 'title'> & { className: string }) {
  const label = <SidebarSessionTitle title={title} className={className} />;
  if (!agent) return label;
  return <span className="min-w-0 flex-1 text-left">
    {label}
    <IdentityDetailSlot id={agent.userId} placement="tree" />
  </span>;
}

/** The leading cell: the face (or the harness glyph), and for a row with sub-agents the chevron in the same 18px cell. */
function LeadingCell({ agent, harness, disabled, expanded, onToggle, label }: {
  agent: SessionRowShellProps['agent'];
  harness: SessionRowShellProps['harness'];
  disabled: boolean;
  expanded: boolean;
  onToggle?: () => void;
  label: string;
}) {
  const swaps = 'group-hover/row:opacity-0 group-row-kbd-focus:opacity-0';
  const shown = 'group-hover/row:opacity-100 group-row-kbd-focus:opacity-100';
  const face = agent ? <span className="flex" data-row-agent-avatar={agent.userId}>
    <Avatar name={agent.name} avatarUrl={agent.avatarUrl} seed={agent.userId} size={ROW_FACE_PX} isAgent />
  </span> : harness ? <AgentIcon id={harness.id} size={14} /> : null;
  const identity = <span className={cn('flex size-full items-center justify-center', disabled && 'opacity-60', onToggle && swaps)}>{face}</span>;
  return (
    <span className="relative me-1 flex size-[18px] shrink-0 items-center justify-center">
      {harness ? <Tooltip>
        <TooltipTrigger render={identity} />
        <TooltipContent className="whitespace-nowrap">{harness.name}</TooltipContent>
      </Tooltip> : identity}
      {onToggle ? (
        <button
          type="button"
          className={cn('absolute inset-0 flex items-center justify-center rounded-sm text-foreground-tertiary-passive opacity-0 hover:bg-row-hover hover:text-foreground active:bg-row-press', shown)}
          aria-label={label}
          aria-expanded={expanded}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onToggle(); }}
        >
          {/* One glyph turned 90°, not two swapped, so the turn can be animated. */}
          <ChevronRight className={cn('size-3.5 transition-transform duration-[var(--dur-fast,120ms)] ease-out', expanded && 'rotate-90')} />
        </button>
      ) : null}
    </span>
  );
}

/** The face in an agent row: the same Avatar the chat list draws, at the row's 18px (the row stays 32 tall). */
const ROW_FACE_PX = 18;

function opening(presentation: AgentStatusPresentation | null): boolean {
  return presentation?.tone === 'starting' || presentation?.tone === 'resuming';
}

function primaryMark(presentation: AgentStatusPresentation | null) {
  return opening(presentation) || presentationAttention(presentation) || presentation?.tone === 'offline' ? presentation : null;
}

function markGlyph(presentation: AgentStatusPresentation, label: string) {
  const glyph = <AgentStatusGlyph presentation={presentation} label={label} />;
  return opening(presentation)
    ? <span className="flex items-center justify-center gap-1 whitespace-nowrap font-sans text-xs text-foreground-passive">{glyph}<span aria-hidden>{label}</span></span>
    : <span className="flex size-[18px] items-center justify-center">{glyph}</span>;
}

function scheduleForQuietRow(schedule: SessionpageScheduleDigest | null, presentation: AgentStatusPresentation | null, unavailable: boolean) {
  // The clock replaces time only when there is a future schedule and no status marker.
  return schedule?.nextAt != null && presentationAttention(presentation) === null && !unavailable && !opening(presentation)
    && presentation?.tone !== 'running' && presentation?.tone !== 'parked' ? schedule : null;
}

type RowMark = { glyph: React.ReactNode | null; lines: string[] };

/**
 * @@@one-row-mark — the row's end says one thing (design review 12-06, B): its own attention or startup mark, else what is running (the
 * glyph, with how many of its folded sub-agents run), else its next scheduled run (the clock); with none of them, the last
 * time. Everything behind it — the sub-agent total, how many run, the next run, that it needs you — is the mark's
 * tooltip, ❌ a count pill beside the name. Unfolded, each sub-agent's row draws its own mark, so the row says only its
 * own state: ❌ the running glyph on an idle row because a sub-agent below it runs (it then read as one more running agent).
 */
function rowMark({ presentation, statusUnavailable, restSchedule, scheduleLines, treeSummary, expanded, doneUnread, translate }: {
  presentation: AgentStatusPresentation | null;
  statusUnavailable: boolean;
  restSchedule: SessionpageScheduleDigest | null;
  scheduleLines: string[];
  treeSummary: SessionBranchSummary | undefined;
  expanded: boolean;
  doneUnread: boolean;
  translate: SessionRowTranslate;
}): RowMark {
  const marked = primaryMark(presentation);
  const selfRuns = !statusUnavailable && (presentation?.tone === 'running' || presentation?.tone === 'parked');
  const running = treeSummary?.active.reduce((sum, state) => sum + state.count, 0) ?? 0;
  const folded = foldedRunning(treeSummary, expanded);
  const runningPresentation = selfRuns ? presentation : folded?.presentation ?? null;
  const lines: string[] = [];
  if (marked) lines.push(translate(`agentStatus.${marked.label}`));
  const total = treeSummary?.total ?? 0;
  if (total > 0) lines.push(running > 0
    ? translate('sidebar.sessionBranchSummary', { count: total, running })
    : translate('sidebar.sessionBranchCount', { count: total }));
  lines.push(...scheduleLines);
  let glyph: React.ReactNode | null = null;
  if (marked) {
    glyph = markGlyph(marked, translate(`agentStatus.${marked.label}`));
  } else if (runningPresentation) {
    // The running glyph as it is everywhere (#6448), at its count's size, in the clock's ink (design review 12-06).
    glyph = <span className="flex h-5 items-center justify-center gap-1 text-[length:var(--font-caption)] leading-none text-foreground-passive tabular-nums [&_.gg-running-glyph]:text-foreground-passive" data-row-running={folded?.count}>
      <AgentStatusGlyph presentation={runningPresentation} label={translate(`agentStatus.${runningPresentation.label}`)} />
      {folded ? <span>{folded.count}</span> : null}
    </span>;
  } else if (statusUnavailable) {
    const label = translate('sidebar.statusUnavailable');
    glyph = <span className="flex size-[18px] items-center justify-center"><span className="size-2 rounded-full border border-foreground-passive" aria-label={label} title={label} data-status-unavailable /></span>;
    lines.unshift(label);
  } else if (restSchedule) {
    glyph = <SidebarScheduleMark digest={restSchedule} emphasized={doneUnread} />;
  }
  return { glyph, lines };
}

/** The running sub-agents the row's mark stands for: only while it is folded, when their own rows are hidden. */
function foldedRunning(summary: SessionBranchSummary | undefined, expanded: boolean): { count: number; presentation: AgentStatusPresentation } | null {
  const active = summary?.active ?? [];
  const [first] = active;
  if (expanded || !first) return null;
  return { count: active.reduce((sum, state) => sum + state.count, 0), presentation: first.presentation };
}

/**
 * The mark again in the hover layer, where the pointer is when it rests on the row's end (the resting mark gives its
 * place to pin / archive there): it carries the tooltip. Not a button — nothing to do on it.
 */
function RowMarkTip({ mark }: { mark: RowMark }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span aria-hidden data-row-mark-tip="" className="flex h-6 min-w-6 items-center justify-center rounded-sm text-foreground-tertiary-passive">
            {mark.glyph ?? null}
          </span>
        }
      />
      <TooltipContent className="max-w-80 whitespace-pre-line" data-testid="sidebar-row-mark-tooltip">{mark.lines.join('\n')}</TooltipContent>
    </Tooltip>
  );
}
