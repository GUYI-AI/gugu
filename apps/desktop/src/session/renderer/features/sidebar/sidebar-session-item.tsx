import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { commandRegistry } from '@renderer/lib/commands/registry';
import { isScreenView, leaveSplit, navigateToGroupRoot, openInWindow, raiseWindowOf, showInWindow, showSessionBeside, stayInEntry } from '@renderer/app/screen-layout-actions';
import { screenLayout } from '@renderer/app/screen-layout';
import { blockKey } from '@/lib/sidebarJoinedGroups';
import { AlertTriangle, Archive, ArrowUpRight, LayoutGrid, LogOut, PanelLeft, Sparkles } from '@/lib/icons'
import { GitFork } from '@/lib/icons'
import { LOCAL_HOST, useInstalledApps } from '@renderer/features/apps/installed-apps';
import { spawnedByAppLabel as getSpawnedByAppLabel } from '@renderer/features/apps/spawned-by-app-label';
import { useShellIdentity } from '@/lib/shellIdentity';
import { observer } from 'mobx-react-lite';
import { useCallback, useRef } from 'react';
import { agentCardBirth } from '@/lib/messages/pendingAgentCardBridge';
import { requestArchiveSession } from '@renderer/features/sessions/archive-session-flow';
import { removeOwnAgentFromGroup } from './remove-own-agent-from-group';
import { moveSessionUnder } from '@renderer/features/sessions/set-session-parent-flow';
import { startSessionFork } from '@renderer/features/sessions/fork-session';
import { copySessionId } from '@renderer/features/sessions/copy-session-id';
import { sessionMenu, type SessionMenuAction } from '@renderer/lib/session-menu';
import { MenuTableItems } from '@/components/MenuTableItems';
import { openSessionInSessionWhenReady } from '@renderer/features/sessions/open-session-in-session';
import { focusedSessionId } from '@renderer/features/sessions/pane-selectors';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import {
  getSessionView,
} from '@renderer/features/sessions/stores/session-selectors';
import {
  useNavigate,
  useParams,
  useWorkspaceSlots,
} from '@renderer/lib/layout/navigation-provider';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { valueOf } from '@/lib/replica';
import { hasStatusSource } from '@shared/core/sessions/initial-agent-status';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { clearDraggedScreenContent, setDraggedScreenContent } from '@renderer/lib/drag-screen-content';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { sessionKeyboardNav } from './session-keyboard-nav';
import { SessionRowShell } from './sidebar-session-row';
import type { SessionBranchSummary } from './sidebar-session-branch';
import { nestVerdict, sessionDropTarget } from './session-drop-target';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useRowHoverCardOpen, useRowHoverCardTrigger } from '@/components/ui/rowHoverCardController';
import { SidebarIdentityCard, sidebarIdentityCard } from './sidebar-identity-card';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { mountedSessionPresentation, type RemoteSidebarSession } from './sidebar-store';
import { sessionPresentation, sessionReading } from '@/lib/agent-wait/watch-status';
import { useShownAgentStatus } from '@/components/chat/useAgentsOnCloudComputer';
import { withMountedSession } from './with-mounted-session';
import { useSessionSchedules } from '@renderer/features/automations/use-session-schedules';
import type { SessionpageScheduleDigest } from '@gugu/session-core/session-record/contract';
import { sessionScheduleDigest } from '@shared/core/automations/session-schedule';
import { agentForksOn } from '@shared/core/agents/agent-payload';
import { useConversationSessionSummary } from '@/hooks/useConversationSessionSummary';
import { sidebarPinMenuAction } from './sidebar-pin';
import { setPinnedToSidebar } from './sidebar-pin-actions';
import { rowPinOf } from './row-pin';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { auxWindows } from '@renderer/app/aux-windows';

// @@@sessionpage otty-state — sidebar CONVERSATION row, hanging directly under its project (spec
// session-page: conversations ARE the sessions; tasks are an invisible workspace container). A
// session-family attention dot is the row-level state that survives root-based grouping. Clicking
// navigates to the owning task and opens THIS conversation's tab (same mechanism as the
// OS-notification focus path).
//
// behavior session-page「会话列表与状态」: 行首挂 harness 身份图标(owner 2026-09-05 拍,推翻此前
// 那句「会话行不显示 provider 图标」)。标的是**跑这条会话的 harness**(Claude Code / Codex /
// …),不是模型 —— 一眼看出这条会话归谁跑。图标随 agent 元数据来,拿不到就整个不渲染:不留占位
// 方块,也就不会在元数据还没到时先撑出一列、到了再塌回去。
type SidebarSessionItemProps = {
  projectId: string;
  sessionId: string;
  /** 'tree' nests under a project; 'section' rows (Pinned / Tasks) sit flush left. */
  rowVariant?: 'tree' | 'section';
  depth?: number;
  hasChildren?: boolean;
  expanded?: boolean;
  treeSummary?: SessionBranchSummary;
  onToggle?: () => void;
  /** #2548 内层侧栏:这条也固定在左侧栏时,标题前挂那枚小侧栏图标(左侧栏里它自己就是一行,不挂)。 */
  sidebarPinMark?: boolean;
  /**
   * #2548 内层侧栏(开关开着):行首画这个 agent 自己的头像,顶替 harness 标;认不出 agent 身份的会话照旧画 harness 标。
   * 行尾的状态标不动。
   */
  agentAvatar?: boolean;
  /**
   * 「其他群加入」那一行:我在别的群建、拉进这个群(`chatId`)的智能体。点开时停在这屏的群(stayInEntry),❌ 跳回建它的那个群;
   * 只有这一行这样开,别的入口照旧(owner 12-05)。它不是这个群的,不在这里归档:行尾与右键是「去「它的群」」(`home`;
   * null = 我已不在那个群)与「移出本群」(owner 12-06)。
   */
  joined?: { chatId: string; home: { chatId: string; name: string } | null };
};

/** Open a session of the sidebar the way clicking its row does. */
export function openSidebarSession(projectId: string, sessionId: string, beside = false, windowId?: string): void {
  const content = { kind: 'session' as const, projectId, sessionId };
  if (raiseWindowOf(content)) return;
  if (windowId) {
    openSessionInSessionWhenReady({ projectId, sessionId, onReady: () => showInWindow(windowId, content) });
    return;
  }
  // behavior session-page「键盘导航」: the highlight is the cursor, so a click moves the cursor too —
  // pressing ↓ right after clicking must continue from the row you just clicked.
  sessionKeyboardNav.syncCursorFromPointer({ kind: 'conversation', projectId, sessionId });
  // ⌘ 点 = 并排放在正看着那块的右边(spec session-page「一屏几块」);只在看这屏的视图上才有「正看着那块」。
  if (beside && isScreenView(appState.navigation.currentViewId)) {
    // The block is placed only once the task can open: one that never gets ready leaves nothing behind.
    openSessionInSessionWhenReady({ projectId, sessionId, onReady: () => showSessionBeside({ projectId, sessionId }) });
    return;
  }
  appState.navigation.navigate('session', { projectId, sessionId });
  openSessionInSessionWhenReady({ projectId, sessionId });
}

/** 侧栏里的一条会话(#6264 别的机器上的会话也是这一行:同一张会话表、点开同一个任务视图)。 */
/** The row's arrival, only within its first moment after the session's birth on this device (agentCardBirth). */
function arrivingRowProps(sessionId: string): { 'data-arriving'?: true } {
  const born = agentCardBirth(sessionId);
  return born !== null && Date.now() - born < ROW_ARRIVAL_MS ? { 'data-arriving': true } : {};
}
/** --dur-med (tokens.css). */
const ROW_ARRIVAL_MS = 200;

export const SidebarSessionItem = observer(function SidebarSessionItem({
  projectId,
  sessionId,
  rowVariant = 'tree',
  depth = 0,
  hasChildren = false,
  expanded = false,
  treeSummary,
  onToggle,
  sidebarPinMark = false,
  agentAvatar = false,
  joined,
}: SidebarSessionItemProps) {
  const { windowId } = useScreenBlock();
  const { navigate } = useNavigate();
  const { currentView } = useWorkspaceSlots();
  const installed = useInstalledApps(LOCAL_HOST);
  const { params } = useParams('session');
  const agents = valueOf(useAgents());
  const { translate } = useSessionMessages();
  const shownStatus = useShownAgentStatus();
  const assistantName = useShellIdentity()?.retiredAssistant?.display_name ?? null;
  // 这一行是谁 —— 指针停在行上,右侧弹出身份卡(#6092;任务名 / 设备 / 文件夹,点一行复制「标签：值」)。
  // 它取代了 #5818 那次「标题就地翻成 agent 名」。会话 ID 不在卡上,在下面右键菜单的「复制会话 ID」。
  // 设置里关掉 = 用户不要这个行为 → 连倒计时都不起。名字是会话的 title(任务只有一个名字)。
  const identityCardEnabled = sidebarStore.agentNameOnHoverEnabled;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const rowAnchor = useCallback(() => rowRef.current, []);
  const identityCard = useRowHoverCardTrigger(sidebarIdentityCard, sessionId, identityCardEnabled);
  const identityCardOpen = useRowHoverCardOpen(sidebarIdentityCard, sessionId) && identityCardEnabled;
  const agentBinding = sessionAgentBindings.bindingFor(sessionId);
  // 挂着的会话读它自己的 store;别的机器上还没挂的读会话目录那一行(列出不挂载,见 sidebar-store)。
  const session = sessionRegistry.get(sessionId)?.sessions.get(sessionId);
  const listed = sidebarStore.remoteSession(projectId, sessionId);
  const machine = machineRegistry.machineOf(projectId);
  const notificationCount = useConversationSessionSummary(sessionId, machine, (summary) => summary?.nativeOwnerNotificationUnreadCount ?? 0);
  // 它给自己排的定时,一台机器一个来源:本机的问本机(automation:* 事件驱动);别的机器上的(挂没挂着都一样)读那台机器
  // 推来的会话目录里那一格 —— 与置顶、未读同一条腿,❌ 再为挂着的那几条各开一条跨网问答。
  const localSchedules = useSessionSchedules(null, sessionId, machine === null);
  const schedule =
    machine === null
      // A mark only: none until this computer answered (`undefined` = the row's "not known"); the task's tray says why.
      ? localSchedules.state === 'value' ? sessionScheduleDigest(localSchedules.value) : undefined
      : (listed ?? sidebarStore.remoteSession(projectId, sessionId))?.summary.schedule;
  const row = session ? rowOfStore(session, schedule) : listed ? rowOfListing(listed) : null;
  const agentUserId = agentBinding?.agentUserId ?? listed?.summary.agent?.userId;
  const identity = useAvatarIdentity(agentUserId ?? '');
  const title = useShownAgentName({ name: row?.title ?? '', agentType: row?.providerId, createdAt: row?.createdAt ?? identity?.created_at ?? undefined });
  const forkParent = row?.forkedFromSessionId
    ? sessionRegistry.get(row.forkedFromSessionId)?.sessions.get(row.forkedFromSessionId)
    : undefined;
  const forkedFromTitle = useShownAgentName({ name: forkParent?.data.title ?? '', agentType: forkParent?.data.providerId, createdAt: forkParent?.data.createdAt });
  if (!row) return null;
  const presentation = shownStatus.presentation(agentUserId, session
    ? mountedSessionPresentation(session, agentUserId)
    : sessionPresentation(listed!.summary, listed!.live, agentUserId));
  const windowContent = windowId ? auxWindows.windows.get(windowId)?.content : undefined;
  const sessionIsActive = windowId
    ? windowContent?.kind === 'session' && windowContent.sessionId === sessionId
    : currentView === 'session' && params.sessionId === sessionId && params.projectId === projectId;
  const sessionView = getSessionView(projectId, sessionId);
  // Active = this conversation's tab is the focused pane's active tab — kind differs by
  // conversation type ('conversation' for PTY, 'acp-chat' for ACP), so check both.
  const focusedPane = sessionIsActive ? sessionView?.paneLayout.focusedPane : undefined;
  const activeConvId = focusedPane ? focusedSessionId(focusedPane) : undefined;
  const isActive = activeConvId === sessionId;

  const providerId = row.providerId;
  const harness = agents?.find((agent) => agent.id === providerId);
  // #6206:没有状态源(终端腿 + 这一家 hooks 为 none)的会话,宿主不陈述任何一态 ⇒ 行上如实说「状态不可用」。
  // 只在 status 为 null 时出现:provider 阻塞等确定事实写出的状态照常优先。
  const statusUnavailable =
    !agentUserId && row.status === null &&
    harness !== undefined &&
    !hasStatusSource({ runtime: row.runtime, hooksKind: harness.capabilities.hooks.kind });

  // spec session-fork-share: fork 自谁 = 父会话此刻的名字,从父会话自己的 store 读(❌ 存一份副本);
  // 父会话没挂上就不写名字。名字可能很长 → tooltip 里截断,否则在窄侧栏竖成一条。
  const forkedFromLabel =
    forkedFromTitle && [...forkedFromTitle].length > 20
      ? `${[...forkedFromTitle].slice(0, 20).join('')}…`
      : forkedFromTitle;

  const launchedByAssistant = sidebarStore.launchedByAssistant(projectId, sessionId);
  const spawnedByExtensionId = row.spawnedByExtensionId;
  const spawnedByAppLabel = getSpawnedByAppLabel({
    extensionId: spawnedByExtensionId,
    installedName: spawnedByExtensionId && installed.state === 'value'
      ? installed.value.appName(spawnedByExtensionId)
      : undefined,
    manifestsLoaded: installed.state === 'value',
  });

  // A row of the inner column (a group's agents) opens inside that group: the screen stays the group's (screen-layout `entry`).
  const openSession = ({ beside = false }: { beside?: boolean } = {}) =>
    windowId ? openSidebarSession(projectId, sessionId, beside, windowId)
      : joined ? stayInEntry(() => openSidebarSession(projectId, sessionId, beside))
      : rowVariant === 'section' ? screenLayout.withinEntry(() => openSidebarSession(projectId, sessionId, beside)) : openSidebarSession(projectId, sessionId, beside);

  const cursor = sessionKeyboardNav.cursor;
  const isCursor = cursor?.kind === 'conversation' && cursor.sessionId === sessionId;
  const isPendingArchive = sessionKeyboardNav.pendingArchiveSessionId === sessionId;

  // 行尾 hover 那个按钮与右键那一格是同一个动作、同一条确认、同一条主进程链路(archive-session-flow)。
  const archiveLabel = translate('session.archiveTaskTitle');
  const requestArchive = () => withMountedSession(projectId, sessionId, () => requestArchiveSession({ sessionId }));
  // 「其他群加入」:去它的群 = 打开那个群(同点左边那一行);移出本群 = 群成员面板里主人请自己的 agent 离开的那一下(同一条确认)。
  const home = joined?.home ?? null;
  const goToHome = home ? () => navigateToGroupRoot(home.chatId) : undefined;
  const removeFromGroup = joined && agentUserId
    ? () => void removeOwnAgentFromGroup(joined.chatId, agentUserId, title, home?.name ?? null)
    : undefined;

  // 置顶 = the row this task shows as in the left list (rowPinOf), the same state the tab and the chat list show.
  const pin = rowPinOf(sessionId, {
    pinned: row.isPinned,
    setPinned: (pinned) => withMountedSession(projectId, sessionId, (_session, manager) => void manager.setSessionPinned(sessionId, pinned)),
  });
  const isPinned = pin.pinned;
  const setPinned = pin.setPinned;
  // #2548 固定到左侧栏 sits next to 置顶, same shape; offered per sidebarPinMenuAction .
  const sidebarPin = sidebarPinMenuAction({
    isPinnedToSidebar: row.isPinnedToSidebar,
  });

  // The row's session menu: the one table (session/renderer/lib/session-menu.ts) the tab, the chat list and the phone draw from.
  const menuRun: Partial<Record<SessionMenuAction, () => void>> = {
    pin: () => setPinned(!isPinned),
    'sidebar-pin': () => setPinnedToSidebar(projectId, sessionId, sidebarPin === 'pin'),
    rename: () => commandRegistry.dispatch('session.rename', { projectId, sessionId }),
    archive: requestArchive,
    ...(goToHome ? { 'go-to-group': goToHome } : {}),
    ...(removeFromGroup ? { 'remove-from-group': removeFromGroup } : {}),
    fork: () => startSessionFork({ projectId, sessionId, navigate, translate }),
    'copy-id': () => void copySessionId(sessionId),
    'leave-split': () => leaveSplit(blockKey.session(sessionId)),
    'open-window': () => openInWindow({ kind: 'session', projectId, sessionId }, undefined, windowId),
  };
  const menuItems = sessionMenu('sidebar-row', {
    pinned: isPinned,
    sidebarPin,
    // 取消并排:这条会话是并排着的一块(screen-layout splitKeys,话题行经 sidebarChatView 读同一份)。
    inSplit: screenLayout.splitKeys.includes(blockKey.session(sessionId)),
    canOpenWindow: true,
    // spec session-fork-share:「任意会话可 fork」—— 问的是**来源那条腿**能不能分叉。
    canFork: agentForksOn(harness?.capabilities, row.runtime),
    ...(removeFromGroup ? { joined: { homeName: home?.name ?? null } } : {}),
  }, new Set(Object.keys(menuRun) as SessionMenuAction[]));

  // 另一条会话拖到这一行上 = 挂到这一条下面(spec session-page「把会话拖成 child」)。挂不上的不给落点(nestVerdict):
  // 它自己不亮;已经挂在这里的、这一行就在它下面的(挂上去成环)标红说原因。
  const nestHere = sessionDropTarget(
    (dragged) => nestVerdict(dragged, { sessionId, title: row.title }),
    (child) => moveSessionUnder(child, { projectId, sessionId, title: row.title }, sidebarStore.parentOf(child.sessionId))
  );

  // @@@done-unread 「做完未读」= idle + 未 seen —— 表达方式见 sidebar-session-row。agent 发给主人的通知没读,
  // 也只是这一行加粗,❌ 出数字(owner 11-05);数字只在聊天页那一行。
  const doneUnread = (agentUserId ? presentation?.emphasis === true : row.status === 'idle' && !row.seen) || notificationCount > 0;

  const badges = (
    <>
      {row.statusSourceFault !== null ? (
        // spec hook-status-derivation「打断边:会话在场文件」:声明了的状态来源读不出 —— 任务照常,只是按 Esc
        // 打断后状态可能不更新。与 fork / 助理那两条同一个形状:前缀小图标,hover 出原因。
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex shrink-0 items-center text-[var(--warn-fg)]" data-testid="sidebar-status-source-fault">
                <AlertTriangle className="size-3" />
              </span>
            }
          />
          <TooltipContent className="max-w-80 whitespace-normal">
            {translate('sidebar.statusSourceFault')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {row.forkedFromSessionId !== undefined ? (
        // spec session-fork-share: fork 会话挂一个 fork 图标(前缀,避开右侧 hover 浮出的
        // 置顶/归档动作),hover 才弹出「fork 自 ×」谱系 —— 不占行宽,不论从哪个入口 fork。
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex shrink-0 items-center text-foreground-tertiary-passive" data-testid="sidebar-forked-from">
                <GitFork className="size-3" />
              </span>
            }
          />
          <TooltipContent className="whitespace-nowrap">
            {translate('sidebar.forkedFrom', { source: forkedFromLabel ?? '' })}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {sidebarPinMark && row.isPinnedToSidebar ? (
        // 与上面几枚同一个形状:前缀小图标,hover 出「也固定在左侧栏」。
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex shrink-0 items-center text-foreground-tertiary-passive" data-testid="sidebar-pinned-to-sidebar">
                <PanelLeft className="size-3" />
              </span>
            }
          />
          <TooltipContent className="whitespace-nowrap">{translate('sidebar.alsoPinnedToSidebar')}</TooltipContent>
        </Tooltip>
      ) : null}
      {launchedByAssistant ? (
        // #7199 个人助理派出来的任务(它自己的会话不在任务区):与上面两条同一个形状,hover 出「助理 X 发起」。
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex shrink-0 items-center text-foreground-tertiary-passive" data-testid="sidebar-launched-by-assistant">
                <Sparkles className="size-3" />
              </span>
            }
          />
          <TooltipContent className="whitespace-nowrap">
            {translate('sidebar.launchedByAssistant', { name: assistantName ?? '' })}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {spawnedByAppLabel ? (
        // behavior tab-extensions「agent 的可见与可控」:扩展起的会话,会话图上要能
        // 表示「由这个扩展发起」;扩展卸载后标记留存,显示为「由已卸载的扩展 X 发起」。
        // 形状照 fork 那条来 —— 前缀小图标 + hover 才出文字,不占这 28px 行的宽度。
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex shrink-0 items-center text-foreground-tertiary-passive">
                <LayoutGrid className="size-3" />
              </span>
            }
          />
          <TooltipContent className="whitespace-nowrap">{spawnedByAppLabel}</TooltipContent>
        </Tooltip>
      ) : null}
    </>
  );

  return (
    <SessionRowShell
      rowRef={rowRef}
      sessionId={sessionId}
      depth={depth}
      hasChildren={hasChildren}
      expanded={expanded}
      treeSummary={treeSummary}
      onToggle={onToggle}
      title={title}
      harness={harness ? { id: providerId, name: harness.name } : null}
      agent={agentAvatar && agentUserId ? { userId: agentUserId, name: title, avatarUrl: identity?.avatar ?? null } : null}
      badges={badges}
      presentation={presentation}
      statusUnavailable={statusUnavailable}
      lastInteractedAt={row.lastInteractedAt}
      schedule={row.schedule ?? null}
      doneUnread={doneUnread}
      isActive={isActive}
      isCursor={isCursor}
      isPendingArchive={isPendingArchive}
      quickActions={{
        ...(goToHome && home ? { lead: { label: translate('sidebar.goToGroup', { name: home.name }), icon: <ArrowUpRight />, onClick: goToHome } } : {}),
        isPinned,
        onSetPinned: setPinned,
        end: removeFromGroup
          ? { label: translate('sidebar.removeFromThisGroup'), icon: <LogOut />, onClick: removeFromGroup }
          : { label: archiveLabel, icon: <Archive />, onClick: requestArchive },
      }}
      onOpen={openSession}
      rowProps={{
        'data-project-id': projectId,
        // 这一行可以拖进 composer 变成一枚 @ 提及(behavior session-page「把会话拖成 @」)。
        // ⚠️ 因此这里**不能**再 `onMouseDown preventDefault` —— 它原本只为「点这一行不抢焦点」
        // 而设,但拦掉 mousedown 的默认动作同时也拦掉了浏览器发起原生拖拽(headless Chromium
        // 实测:拦了就连 dragstart 都不发)。行内那枚标题按钮同理,见 allowNativeDrag。
        // 双击 = 单独成窗(右键「在新窗口打开」那一项):前两下单击已经照常打开了它,openInWindow 把它从这屏拿走。
        onDoubleClick: menuRun['open-window'],
        draggable: true,
        onDragStart: (e) => {
          // 拖起来就不是在看这张卡了。
          identityCard.dismiss();
          // 带上项目:落在一块的边上时,分出来的那块要开这条会话的页(spec session-page「一屏几块」)。
          setDraggedScreenContent(e.dataTransfer, { kind: 'session', sessionId, title: row.title, projectId }, e.currentTarget);
        },
        onDragEnd: clearDraggedScreenContent,
        ...nestHere,
        'data-row-hover-trigger': identityCard['data-row-hover-trigger'],
        onPointerEnter: identityCard.onPointerEnter,
        onPointerLeave: identityCard.onPointerLeave,
        onPointerDown: identityCard.onPointerDown,
        onContextMenu: identityCard.dismiss,
        // @@@card-arrival - the row of an agent this device just made in a group comes in with its card: it fades in over
        // --dur-med from that instant, ❌ grows (a row height is not animated, check-panel-motion; no transition on rows).
        ...arrivingRowProps(sessionId),
      }}
      after={
        identityCardOpen ? (
          <SidebarIdentityCard
            projectId={projectId}
            sessionId={sessionId}
            title={row.title}
            displayTitle={title}
            anchor={rowAnchor}
          />
        ) : null
      }
      menu={<MenuTableItems items={menuItems} onAction={(id) => menuRun[id]!()} testIdPrefix="sidebar-session-menu" />}
    />
  );
});

type SessionInRegistry = NonNullable<ReturnType<NonNullable<ReturnType<typeof sessionRegistry.get>>['sessions']['get']>>;

/** 一行要画的东西:挂着的会话与会话目录里的一行,两种来路同一个形状。 */
type SidebarRowData = {
  providerId: string;
  title: string;
  createdAt?: string;
  status: SessionInRegistry['status'];
  detail: SessionInRegistry['detail'];
  seen: boolean;
  runtime: 'acp' | 'pty';
  isPinned: boolean;
  isPinnedToSidebar: boolean;
  /** 父会话;有 = 子会话,不进左侧栏(#2548)。 */
  parentSessionId: string | null;
  lastInteractedAt: string | null | undefined;
  /** fork 来源会话:目录里没有,点开(挂上)之后才显示。 */
  forkedFromSessionId: string | undefined;
  spawnedByExtensionId: string | null | undefined;
  /** 声明了的状态来源读不出(spec hook-status-derivation「打断边:会话在场文件」):一句原因。 */
  statusSourceFault: string | null;
  /** 它给自己排的定时;null = 没有,undefined = 不知道(老宿主的目录行),两种都不画。 */
  schedule: SessionpageScheduleDigest | null | undefined;
};

function rowOfStore(session: SessionInRegistry, schedule: SessionpageScheduleDigest | null | undefined): SidebarRowData {
  return {
    providerId: session.data.providerId,
    title: session.data.title,
    createdAt: session.data.createdAt,
    status: session.status,
    detail: session.detail,
    seen: session.seen,
    runtime: session.data.runtime ?? 'pty',
    isPinned: session.data.isPinned === true,
    isPinnedToSidebar: session.data.isPinnedToSidebar === true,
    parentSessionId: session.data.parentSessionId ?? null,
    lastInteractedAt: session.data.lastInteractedAt,
    forkedFromSessionId: session.data.forkedFrom?.sessionId,
    spawnedByExtensionId: session.data.spawnedByExtensionId,
    statusSourceFault: session.statusSourceFault,
    schedule,
  };
}

/** Metadata plus identity-free task readings; identified agents use presence above. */
function rowOfListing({ summary }: RemoteSidebarSession): SidebarRowData {
  const reading = summary.agent?.userId ? null : sessionReading(summary);
  return {
    providerId: summary.harness,
    title: summary.title,
    status: (reading?.status ?? null) as SessionInRegistry['status'],
    detail: (reading?.detail ?? null) as SessionInRegistry['detail'],
    seen: summary.unseen !== true,
    runtime: summary.runtime === 'acp' ? 'acp' : 'pty',
    isPinned: summary.isPinned === true,
    isPinnedToSidebar: summary.isPinnedToSidebar === true,
    parentSessionId: summary.parentConversationId ?? null,
    lastInteractedAt: summary.lastInteractedAt,
    forkedFromSessionId: undefined,
    spawnedByExtensionId: summary.spawnedByExtensionId,
    // 会话级标注只随本机写入者的状态输出到达;目录里另一台机器的行没有(与 providerBlocker 一样)。
    statusSourceFault: null,
    schedule: summary.schedule,
  };
}
