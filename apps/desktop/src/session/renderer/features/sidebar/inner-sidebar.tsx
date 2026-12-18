import { useRosters } from '@/lib/rosterChanges';
import { ChevronLeft, Search } from '@/lib/icons';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, type ReactNode } from 'react';
import { Avatar } from '@/components/Avatar';
import { AvatarUnread } from '@/components/AvatarUnread';
import { chatLineCalls, chatLineNews } from '@/lib/chatLineUnread';
import { summaryLineRow, useChatSummaries, type ChatSummary } from '@/lib/chatSummariesBridge';
import { setComposerVerb, useComposerVerb } from '@/lib/composerVerbBridge';
import {
  innerSidebarTopicsSlotKey,
  readInnerSidebarTopicsAll,
  setInnerSidebarTopicsAll,
  useInnerSidebarTopicsAll,
  useInnerSidebarTopicsView,
  type InnerSidebarTopicsView,
} from '@/lib/innerSidebarBridge';
import { readShellSlots } from '@/lib/shellSlots';
import { navigateToGroupRoot, showGroupOnScreen } from '@renderer/app/screen-layout-actions';
import { blockReturnDropTarget } from '@renderer/app/block-grip';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import {
  chatAgentCounts,
  chatAgentNeedsYou,
  chatAgentSection,
  myAgentsInChat,
  myAgentsJoinedChat,
  openSessionAncestors,
  type ChatAgentEntry,
} from './chat-agents';
import { innerSidebarChat, type InnerSidebarRoomAnchor } from './inner-sidebar-anchor';
import { chatScope, homeGroupOf, sidebarFamilies } from './inner-sidebar-scope';
import { setSidebarFold, sidebarFolds } from './sidebar-folds';
import {
  InnerHeadRowLayout,
  InnerModuleStack,
  InnerSidebarFoldButton,
  innerSectionEmptyClass,
} from './inner-sidebar-parts';
import { SidebarGroupToggle } from './sidebar-group-toggle';
import { SidebarUnreadCount } from './sidebar-unread-count';
import { TopicViewport } from './topic-viewport';
import { SidebarMoreRow } from './sidebar-more-row';
import {
  SidebarContainer,
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  sidebarCountClass,
  sidebarGroupHeaderClass,
} from './sidebar-primitives';
import { sessionDropTarget } from './session-drop-target';
import { moveSessionUnder } from '@renderer/features/sessions/set-session-parent-flow';
import { SidebarSessionItem } from './sidebar-session-item';
import { MicroLabel } from '@renderer/lib/ui/label';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { auxWindows } from '@renderer/app/aux-windows';

// #2548 内层侧栏:桌面上打开一个用户群或一个项目时,左边列表与对话之间多出来的一列(手机永不出现)。分区顺序:群里「话题」在上、「我的智能体」在下;项目与群同序。
// 私聊(连派过子会话的智能体)没有这一列(推翻 #2574):子会话从它的详情页进。
// 手机永不出现是结构上的:这一列住在会话页的工作区里,手机壳不画工作区(check-ui-visual-spec 守着「任务渲染层只在桌面」)。
// 这一列只重排现有的组件:头一行是侧栏顶上那几行动作行(SidebarMenuButton)画这个群 / 项目自己,分区头是侧栏分区头,
// 智能体行是任务区那一行(SidebarSessionItem,行首换成 agent 自己的头像:agentAvatar),话题行由壳画进「话题」那一格(components/ChatListSlotHost.tsx →
// InnerSidebarTopics,同一个动作行的样子)。这一列里 ❌ 找的框:找东西用列表顶上那个搜索(开着群时先搜这个群,sidebar-search-trigger)。
// 这一列属于整屏的群入口(@@@screen-home,home-column.tsx),在分屏消息区左边画一份;收起时屏幕左上角浮出一颗展开钮。

/** 主区此刻打开着的会话(不在会话页 = null)。 */
function openSessionId(): string | null {
  const { pageViewId: currentViewId, viewParamsStore } = appState.navigation;
  if (currentViewId !== 'session') return null;
  return (viewParamsStore.session as { sessionId?: string } | undefined)?.sessionId ?? null;
}

// 它住在 inner-sidebar-anchor(轻,列表顶上的搜索也读它);从这里照旧拿得到。
export { innerSidebarChat };
export { chatScope, mySidebarAgents } from './inner-sidebar-scope';

/**
 * The screen's shared column (@@@screen-home, home-column.tsx): its home group's. The head row is lit
 * while the block shows that group itself (`active`), ❌ a topic or a task of it.
 */
export const HomeColumnBody = observer(function HomeColumnBody({ home, active, place }: { home: InnerSidebarRoomAnchor; active: boolean; place: string }) {
  const summaries = useChatSummaries();
  const families = sidebarFamilies.get();
  // 「全部」只对那一个对话:这一列走了,它的「全部」也收回。
  const chatId = home.chatId;
  const rosters = useRosters([chatId]);
  useEffect(() => () => { if (chatId && readInnerSidebarTopicsAll() === chatId) setInnerSidebarTopicsAll(null); }, [chatId]);
  // 换一个对话 = 新的一列(分区收起都是这一个对话的);同一个对话里切「全部 / 返回」不重建,滚动位置留着。
  return (
    <InnerSidebarColumn
      key={home.chatId}
      anchor={home}
      summary={summaries.get(home.chatId) ?? null}
      lineCalls={headLineCalls(summaries, home.chatId)}
      headActive={active}
      place={place}
      agents={myAgentsInChat(families.entries, chatScope(home, summaries))}
      joined={myAgentsJoinedChat(families.entries, chatScope(home, summaries), new Set(rosters[home.chatId]))}
    />
  );
});

/** The group's line in the chat list counts what calls you in it and in its topics (chatLineCalls): the head row shows that same number. */
function headLineCalls(summaries: ReadonlyMap<string, ChatSummary>, chatId: string): number {
  const rows = [...summaries].filter(([id, summary]) => id === chatId || summary.sourceChatId === chatId).map(([id, summary]) => summaryLineRow(id, summary));
  return chatLineCalls(rows).get(chatId) ?? 0;
}

const InnerSidebarColumn = observer(function InnerSidebarColumn({
  anchor,
  summary,
  lineCalls,
  headActive,
  place,
  agents,
  joined,
}: {
  anchor: InnerSidebarRoomAnchor;
  summary: ChatSummary | null;
  /** What calls you in this group and its topics, as its chat-list line counts it (headLineCalls). */
  lineCalls: number;
  headActive: boolean;
  place: string;
  agents: readonly ChatAgentEntry[];
  /** 「其他群加入」:我在别处建、拉进这个群的智能体(myAgentsJoinedChat)。 */
  joined: readonly ChatAgentEntry[];
}) {
  const levelTwo = useInnerSidebarTopicsAll() === anchor.chatId;
  const topicsView = useInnerSidebarTopicsView(anchor.chatId);
  return (
    <InnerSidebarFrame kind={anchor.kind} chatId={anchor.chatId}>
      <InnerHeadRow anchor={anchor} summary={summary} lineCalls={lineCalls} active={headActive} />
      {/* 第 16 版稿的次序:「话题」在上、「智能体」在下。搜索图标在这一列里原地摊开全部话题(带搜索),
          收走下面的「智能体」,「搜索 / ‹ 返回」因此永远在同一个位置;主区照旧是当前会话。 */}
      <InnerModuleStack open={levelTwo ? 'topics' : null} modules={[
        { id: 'topics', node: <InnerTopicsSection chatId={anchor.chatId} place={place} levelTwo={levelTwo} view={topicsView} /> },
        { id: 'agents', node: <InnerAgentsSection anchor={anchor} agents={agents} joined={joined} /> },
      ]} />
    </InnerSidebarFrame>
  );
});

/**
 * 群的这一列本身:一块里正文左边那一列(home-column);里面是头一行(这一列顶上那条带)与分区。
 * 宽度由那一块的那一格给(拖它右边缘调 #2642),这一列只铺满它;收起时它照旧挂着,那一格收到 0 宽。
 */
const InnerSidebarFrame = observer(function InnerSidebarFrame({
  kind,
  chatId,
  children,
}: {
  kind: InnerSidebarRoomAnchor['kind'];
  chatId?: string;
  children: ReactNode;
}) {
  return (
    // isolate:分区头、行里那几层 z 序关在这一列里,❌ 压过左边列表那根拖动分隔条。
    // 这一列是这个群那张卡片的左半边(owner 11-26 方向 A,GUYI-AI/gugu-dev#1515,desktop-shell.css @@@inner-on-card):卡片的底、左缘圆角与细线,
    // 和消息之间不画线;和零级栏之间的分界就是卡片边。收起时(那一块摘掉正文上的 data-inner-column)卡片收回自己的左角。
    // 屏上一块的 ⋮⋮ 拖回这一列 = 那块从这屏拿走(取消并排,block-grip)。
    <div
      data-region="inner-sidebar"
      data-inner-sidebar-chat={chatId}
      data-inner-sidebar-kind={kind}
      className="relative isolate flex h-full w-full flex-col text-foreground-tertiary-muted"
      {...blockReturnDropTarget()}
    >
      <SidebarContainer className="min-h-0 w-full flex-1">
        <SidebarContent className="flex flex-col">{children}</SidebarContent>
      </SidebarContainer>
    </div>
  );
});

/** 群或项目的脸:自己设的头像,没设就是默认头像(同聊天列表那一行)。 */
function GroupHeadAvatar({ chatId, summary }: { chatId: string; summary: ChatSummary | null }) {
  return <Avatar name={summary?.name ?? ''} avatarUrl={summary?.avatar} seed={chatId} size={40} variant="group" />;
}

/**
 * 头一行就是这个群 / 项目自己:头像 + 名字,点它回到它的主群聊(owner 11-14)。
 * 第二行直接在群 / 项目里创建智能体;收起按钮常驻在块外最右。❌ 悬停「⋯」(第 16 版稿):群的那些项在详情页里。
 * 项目那份菜单在项目页签的右键里。
 * 头像右上角挂的未读和左边列表这个群那一行是同一个(shuxue 12-18):叫到你的红数(主聊天加话题,chatLineCalls),
 * 其余主聊天的新消息一颗灰点(chatLineNews)。点开群停在话题里时,主聊天的未读只有从这一行进得去。
 */
const InnerHeadRow = observer(function InnerHeadRow({
  anchor,
  summary,
  lineCalls,
  active,
}: {
  anchor: InnerSidebarRoomAnchor;
  summary: ChatSummary | null;
  lineCalls: number;
  active: boolean;
}) {
  const { translate } = useSessionMessages();
  const { chatId } = anchor;
  const { windowId } = useScreenBlock();
  const name = summary?.name ?? '';
  const creating = useComposerVerb(chatId) === 'task';
  const newAgent = () => {
    setComposerVerb(chatId, 'task', '', { name, joinable: true });
    showGroupOnScreen(chatId, false, windowId);
  };
  // #2600 挂了文件夹的群和别的群一样戴群自己的头像(没设 = 成员拼图),❌ 文件夹封面。
  const news = summary !== null && chatLineNews(summaryLineRow(chatId, summary), lineCalls);
  const avatar: ReactNode = <AvatarUnread calls={lineCalls} news={news}><GroupHeadAvatar chatId={chatId} summary={summary} /></AvatarUnread>;
  return (
    <InnerHeadRowLayout headKey={chatId} name={name} avatar={avatar} active={active} onOpen={(beside) => { setInnerSidebarTopicsAll(null); navigateToGroupRoot(chatId, beside, windowId); }} trailingButtons={1}
      createAction={{ label: translate('sidebar.createAgent'), onClick: newAgent, active: creating }}>
      <InnerSidebarFoldButton />
    </InnerHeadRowLayout>
  );
});

const InnerTopicsSection = observer(function InnerTopicsSection({ chatId, place, levelTwo, view }: { chatId: string; place: string; levelTwo: boolean; view: InnerSidebarTopicsView | null }) {
  const { translate } = useSessionMessages();
  const collapsed = sidebarFolds.has('inner:topics');
  const slot = useCallback(
    (element: HTMLDivElement | null) => readShellSlots()?.setSlot(innerSidebarTopicsSlotKey(chatId, place), element),
    [chatId, place]
  );
  return (
    <SidebarGroup className="relative mb-2 flex shrink-0 flex-col" data-inner-sidebar-section="topics">
      <div className={sidebarGroupHeaderClass}>
        <span className="flex items-center gap-1">
          <SidebarGroupToggle
            label={translate('sidebar.topics')}
            count={0}
            collapsed={collapsed}
            onToggle={() => setSidebarFold('inner:topics', !collapsed)}
            ariaLabel={translate(collapsed ? 'sidebar.expandTopics' : 'sidebar.collapseTopics')}
          />
          {/* An empty section says so on its own line (noTopics); its title carries no 「0」 (design review 12-06). */}
          {view && view.total > 0 ? <span className={sidebarCountClass}>{view.total}</span> : null}
          {/* 收起时标题旁挂里面叫到你的(同「对话」分区头那个未读数)。 */}
          {collapsed ? <SidebarUnreadCount count={view?.calling ?? 0} /> : null}
        </span>
        {/* 全部话题只有这一个入口(#2548 ⑦「一个去处一个入口」):❌ 行底下再一行「全部 N 个话题」。
            画成搜索图标(刘威 11-29):摊开后顶上就是搜索框(已聚焦),大家本来就把它当搜索用。 */}
        {!collapsed ? (
          levelTwo ? (
            <Button variant="ghost" size="xs" data-inner-topics-drill="back" onClick={() => setInnerSidebarTopicsAll(null)}>
              <ChevronLeft data-icon="inline-start" />
              {translate('common.back')}
            </Button>
          ) : (
            <Button variant="ghost" size="icon-xs" data-inner-topics-drill="all" aria-label={translate('sidebar.searchTopics')} onClick={() => setInnerSidebarTopicsAll(chatId)}>
              <Search />
            </Button>
          )
        ) : null}
      </div>
      {/* 话题行画进这一格(壳那棵树);格子里的东西归壳管,这一侧 ❌ 往里放子元素。左右留白归 list body(SidebarMenu)。 */}
      {collapsed ? null : (
        <TopicViewport all={levelTwo} total={view?.total ?? 0} label={translate('sidebar.resizeTopics')}>
          <div ref={slot} data-region="inner-sidebar-topics" className="min-h-0" />
        </TopicViewport>
      )}
      {!collapsed && !levelTwo && view?.total === 0 ? (
        <div className={innerSectionEmptyClass}>{translate('sidebar.noTopics')}</div>
      ) : null}
    </SidebarGroup>
  );
});

/**
 * 「智能体」:标题旁 ❌ 数(第 16 版稿只有「话题」挂数),❌ 药丸、❌「需要你 / 运行中」组头(#2548 ⑥):一张平的表(chatAgentSection),
 * 按最近的动静排,状态只看行尾那几个记号。群里也只列我的(owner 11-12),所以标题写「我的智能体」;「话题」只列我加入了的,标题写「我的话题」(界面减法 yangchichi 11-23)。
 */
const InnerAgentsSection = observer(function InnerAgentsSection({ anchor, agents, joined }: { anchor: InnerSidebarRoomAnchor; agents: readonly ChatAgentEntry[]; joined: readonly ChatAgentEntry[] }) {
  const { translate } = useSessionMessages();
  const { windowId } = useScreenBlock();
  const windowContent = windowId ? auxWindows.windows.get(windowId)?.content : undefined;
  const collapsed = sidebarFolds.has('inner:agents');
  // 「展开显示」点开了没有,记在侧栏同一张表里,键与项目 / 任务分区分开。
  const foldKey = `chat:${anchor.chatId}`;
  const showAll = sidebarStore.idleExpandedProjectIds.has(foldKey);
  // 主区打开着的会话(#2630):它的家族 ❌ 收进「展开显示」;是子会话就把它上面几层展开一次(之后照样能手动收起)。
  const open = windowId ? windowContent?.kind === 'session' ? windowContent.sessionId : null : openSessionId();
  const ancestorsKey = openSessionAncestors(agents, open).join(',');
  useEffect(() => {
    if (ancestorsKey) sidebarStore.expandSessions(ancestorsKey.split(','));
  }, [ancestorsKey]);
  const list = chatAgentSection(agents, { expanded: sidebarStore.expandedSessionIds, showAll, open });
  const total = chatAgentCounts(agents).total;
  // A sub-session of this list dragged onto the section header goes back to the top level (spec session-page「把会话拖成 child」).
  const unnestHere = sessionDropTarget(
    (dragged) => sidebarStore.parentOf(dragged.sessionId) !== null && agents.some((agent) => agent.id === dragged.sessionId),
    (child) => moveSessionUnder(child, null, sidebarStore.parentOf(child.sessionId))
  );
  return (
    <SidebarGroup className="relative mb-2 flex shrink-0 flex-col" data-inner-sidebar-section="agents">
      <div className={sidebarGroupHeaderClass} {...unnestHere}>
        <span className="flex items-center gap-1">
          <SidebarGroupToggle
            label={translate('sidebar.agents')}
            count={0}
            collapsed={collapsed}
            onToggle={() => setSidebarFold('inner:agents', !collapsed)}
            ariaLabel={translate(collapsed ? 'sidebar.expandAgents' : 'sidebar.collapseAgents')}
          />
          {collapsed ? <SidebarUnreadCount count={chatAgentNeedsYou(agents)} /> : null}
        </span>
      </div>
      {collapsed ? null : total === 0 ? (
        <div className={innerSectionEmptyClass}>{translate('sidebar.noAgents')}</div>
      ) : (
        <SidebarMenu className="pb-1" data-inner-rows="">
          {list.rows.map((row) => (
            <SidebarSessionItem
              key={row.sessionId}
              projectId={row.projectId}
              sessionId={row.sessionId}
              rowVariant="section"
              depth={row.depth}
              hasChildren={row.hasChildren}
              expanded={sidebarStore.expandedSessionIds.has(row.sessionId)}
              treeSummary={row.summary}
              onToggle={() => sidebarStore.toggleSessionExpanded(row.sessionId)}
              sidebarPinMark
              agentAvatar
            />
          ))}
          {list.overflow > 0 ? <SidebarMoreRow foldKey={foldKey} expanded={showAll} hiddenCount={list.overflow} /> : null}
        </SidebarMenu>
      )}
      {collapsed || joined.length === 0 ? null : <JoinedAgentsBlock chatId={anchor.chatId} agents={joined} open={open} />}
    </SidebarGroup>
  );
});

/**
 * 「其他群加入」(owner 12-05 稿):「我的智能体」下面单独一块,行同上面那块。点一行停在这个群(joined):主区开它的会话,
 * 侧栏仍是这个群 —— 只有这一行这样开;别的入口照旧回到建它的那个群。行尾是去它的群、移出本群(owner 12-06)。
 */
const JoinedAgentsBlock = observer(function JoinedAgentsBlock({ chatId, agents, open }: { chatId: string; agents: readonly ChatAgentEntry[]; open: string | null }) {
  const { translate } = useSessionMessages();
  const summaries = useChatSummaries();
  const bornIn = new Map(agents.map((agent) => [agent.id, agent.bornInChatId]));
  const list = chatAgentSection(agents, { expanded: sidebarStore.expandedSessionIds, showAll: true, open });
  return (
    <div data-inner-joined-agents="">
      <div className={sidebarGroupHeaderClass}>
        <MicroLabel className="text-foreground-muted">{translate('sidebar.joinedAgents')}</MicroLabel>
      </div>
      <SidebarMenu className="pb-1" data-inner-rows="">
        {list.rows.map((row) => (
          <SidebarSessionItem
            key={row.sessionId}
            projectId={row.projectId}
            sessionId={row.sessionId}
            rowVariant="section"
            depth={row.depth}
            hasChildren={row.hasChildren}
            expanded={sidebarStore.expandedSessionIds.has(row.sessionId)}
            treeSummary={row.summary}
            onToggle={() => sidebarStore.toggleSessionExpanded(row.sessionId)}
            sidebarPinMark
            agentAvatar
            joined={{ chatId, home: homeGroupOf(bornIn.get(row.sessionId), summaries) }}
          />
        ))}
      </SidebarMenu>
    </div>
  );
});
