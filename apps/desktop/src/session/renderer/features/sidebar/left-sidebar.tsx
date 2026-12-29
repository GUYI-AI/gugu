import { readShellSlots } from '@/lib/shellSlots';
import { SidebarConversationFilters } from './sidebar-conversation-filters';
import { observer } from 'mobx-react-lite';
import React from 'react';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useShellIdentity } from '@/lib/shellIdentity';
import { isRetiredAssistantAgent } from '@gugu/core/shared/retiredAssistant';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { SIDEBAR_MAX_WIDTH_PX, sidebarRailTextOpacity, useLeftRailLayout, useSidebarProgressFollow, useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { useNavigate, useWorkspaceSlots } from '@renderer/lib/layout/navigation-provider';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { cn } from '@renderer/utils/utils';
import { SidebarContainer, SidebarContent } from './sidebar-primitives';
import { sessionKeyboardNav } from './session-keyboard-nav';
import { CHAT_SELECTION_HEAD, CHAT_SELECTION_FOOT, publishSidebarChatView } from '@/lib/sidebarChatsBridge';
import { SidebarOneListEmpty } from './sidebar-one-list-empty';
import { useNativeConversationChat } from '@/hooks/useNativeConversationChat';
import { sessionPagesOnScreen } from '@renderer/app/sessions-on-screen';
import { getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { hasWorkspaceFailure } from '@renderer/features/sessions/stores/session-page-guards';
import { screenLayout } from '@renderer/app/screen-layout';
import { SidebarOneList } from './sidebar-one-list';
import { innerSidebarChat } from './inner-sidebar';
import { RailRowHint } from './rail-row-hint';
import { ONE_LIST_ROW_SIZE_PX, SidebarOneListFoot, SidebarOneListHead, SidebarOneListTop } from './sidebar-one-list-chrome';
import './sidebar-list-fold.css';

// #2548 the desktop left sidebar, one list (界面减法: the zero rail, the window's leftmost column): the head (「«」), the
// search field, 创建智能体 + 「+」, then ONE list (SidebarOneList), then the foot (my avatar and its menu, 已安排, 会话历史,
// the bell) (sidebar-one-list-chrome). Collapsed = a rail of the list's avatars: the same content, not moved, with its text
// hidden. Desktop only: the task renderer never runs in the phone shell.
const ONE_LIST_ROW_RADIUS_PX = 12;

/**
 * A single clipping shape and label mask for the desktop list. Use the existing fold clock; read available row width
 * only from the scroller's observer, never in the frame writer. No geometry or inherited variables on individual rows.
 */
function useSidebarListPaint() {
  const clipId = React.useId();
  const labelId = React.useId();
  const clip = React.useRef<SVGRectElement>(null);
  const label = React.useRef<SVGRectElement>(null);
  const fold = React.useRef({ progress: 1, width: SIDEBAR_MAX_WIDTH_PX });
  const paint = React.useCallback((element: HTMLDivElement) => {
    const { progress, width } = fold.current;
    const size = ONE_LIST_ROW_SIZE_PX;
    const inkWidth = String(Math.min(width, size + (width - size) * progress));
    const alpha = String(Math.round(sidebarRailTextOpacity(progress) * 255) / 255);
    if (clip.current?.getAttribute('width') !== inkWidth) clip.current?.setAttribute('width', inkWidth);
    // The clip is for the fold only: at rest it would cut the selected card's shadow. The pinned tray is one element: it narrows itself.
    const folding = progress > 0 && progress < 1;
    element.toggleAttribute('data-folding', folding);
    const tray = element.querySelector<HTMLElement>('[data-pinned-tray]');
    if (tray) tray.style.width = folding ? `${inkWidth}px` : '';
    if (label.current?.getAttribute('fill-opacity') !== alpha) label.current?.setAttribute('fill-opacity', alpha);
  }, []);
  const scrollRef = useSidebarProgressFollow<HTMLDivElement>((element, progress, rail) => {
    fold.current.progress = rail ? 0 : progress;
    paint(element);
  });
  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      fold.current.width = entry.contentRect.width;
      paint(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [paint, scrollRef]);
  return { scrollRef, clipId, clip, labelId, label };
}

const setSelectionHead = (node: HTMLDivElement | null) => readShellSlots()?.setSlot(CHAT_SELECTION_HEAD, node);
const setSelectionFoot = (node: HTMLDivElement | null) => readShellSlots()?.setSlot(CHAT_SELECTION_FOOT, node);

function setCallSlot(element: HTMLDivElement | null) {
  if (!element) return;
  const slots = readShellSlots();
  slots?.setSlot('sidebar-voice-call', element);
  // Commit the new layout once, then slide the filters and list from their previous positions.
  let height = element.offsetHeight;
  const observer = new MutationObserver(() => {
    const next = element.offsetHeight;
    const delta = height - next;
    height = next;
    if (!delta || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (let row = element.nextElementSibling; row; row = row.nextElementSibling) {
      row.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: 300, easing: 'ease-out' });
    }
  });
  observer.observe(element, { childList: true });
  return () => {
    observer.disconnect();
    slots?.setSlot('sidebar-voice-call', null);
  };
}

/** The rail is the sidebar's attribute, written in the frame the edge lands with the layer's width, not by a re-render. */
function followRail(list: HTMLElement, _progress: number, railLayout: boolean) {
  list.toggleAttribute('data-sidebar-rail', railLayout);
}

/** The hint re-renders when the rail flips, on its own, not the whole sidebar with its rows. */
function RailHint({ list }: { list: React.RefObject<HTMLElement | null> }) {
  return <RailRowHint list={list} enabled={useLeftRailLayout()} />;
}

export const LeftSidebar: React.FC = observer(function LeftSidebar() {
  const { navigate } = useNavigate();
  // The page laid out, ❌ a modal over it (@@@page-modal): the market opened over a group keeps the group's row lit.
  const { pageView: currentView } = useWorkspaceSlots();
  const { isLeftOpen } = useWorkspaceLayoutContext();

  // #5818 侧栏每一行 hover 要说「这一行是哪个 agent」:本机花名册整份读一次,之后靠 provisioned /
  // renamed 两条既有事件增量更新。要这张表的就是侧栏,所以由它点火;start() 幂等,收起再展开不重读。
  React.useEffect(() => {
    sessionAgentBindings.start();
  }, []);

  // #6264 别的机器上的项目与本机项目混排在「项目」分区里(按 Zed):侧栏挂上就开始跟那些机器的会话列表。
  // start() 幂等;桥晚到 / 登出被拆,store 自己跟着走。
  React.useEffect(() => {
    remoteHostsStore.start();
  }, []);

  const { settings: interfaceSettingsReading } = useAppSettingsKey('interface');
  const interfaceSettings = interfaceSettingsReading.state === 'value' ? interfaceSettingsReading.value.value : undefined;

  // #5818 「悬浮时这一行变成它是谁」的开关,设置镜像进 store —— 读在设置里,用在每一行上。
  // #7199 个人助理不住在任务区:它是谁(壳按库里的标记认出来,经助理那座桥发过来),交给 store 去藏它自己的会话。
  const assistantAgentId = useShellIdentity()?.retiredAssistant?.id ?? null;
  const activeSessionId = currentView === 'session' ? appState.navigation.viewParamsStore.session?.sessionId : undefined;
  const activeAgentId = activeSessionId ? sessionAgentBindings.bindingFor(activeSessionId)?.agentUserId : undefined;
  React.useEffect(() => {
    sidebarStore.setRetiredAssistantId(assistantAgentId);
    // Identity may arrive after restoring an old task URL. Re-run the same route guard when it does.
    if (isRetiredAssistantAgent(activeAgentId, assistantAgentId)) appState.navigation.revalidate();
  }, [assistantAgentId, activeAgentId]);
  const agentNameOnHoverEnabled = interfaceSettings?.showLeftSidebarAgentNameOnHover ?? true;
  React.useEffect(() => {
    sidebarStore.setAgentNameOnHoverEnabled(agentNameOnHoverEnabled);
  }, [agentNameOnHoverEnabled]);
  const railed = !isLeftOpen;
  const railLayout = useLeftRailLayout();
  // What the rows look like follows the open/close progress, not the open state: the state flips the moment collapsing
  // starts (or only on release, for a drag), the progress is what is on screen.
  const listRef = useSidebarProgressFollow<HTMLDivElement>(followRail);
  const paint = useSidebarListPaint();

  // 创建智能体 (what 新建任务 did) always lands on the dedicated compose view.
  const handleNewSession = () => {
    // behavior session-page「键盘导航」: it is the first station on the chain, so clicking it parks the cursor there.
    sessionKeyboardNav.syncCursorFromPointer({ kind: 'new-session' });
    navigate('new-session');
  };

  // 壳画的对话列表要知道:正看着哪条对话(那一行高亮)。#2548 内层侧栏开着时是它那个群:点进它里面的一个智能体,
  // 正文换成那条会话,那一行仍亮着(innerSidebarChat 是 mobx 的 box,这个 observer 读它就跟着变)。
  const viewedChatId =
    useNativeConversationChat(currentView === 'session'
      ? (appState.navigation.viewParamsStore.session as { sessionId?: string } | undefined)?.sessionId
      : currentView === 'screen' ? screenLayout.recentSession?.sessionId : undefined) ?? (currentView === 'chat'
      ? ((appState.navigation.viewParamsStore.chat as { chatId?: string } | undefined)?.chatId ?? null)
      : null);
  // 正看着的是一条对话自己(它在列表里有自己那一行,比如群旁边的一条私聊):亮它那一行。
  const innerChatId = innerSidebarChat.get()?.chatId ?? null;
  const focusedChatId = currentView === 'chat' ? viewedChatId : innerChatId ?? viewedChatId;
  // 拼在一屏的几组:壳画的「对话」也把同一组的几行并在一处。
  const joinedGroups = sidebarStore.joinedGroups;
  // The open page already explains its workspace failure. Other agents and off-screen failures keep their marks.
  const explainedErrors = sessionPagesOnScreen().flatMap(({ projectId, sessionId }) => {
    if (!hasWorkspaceFailure(getSessionPageStore(projectId, sessionId))) return [];
    const agentId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
    return agentId ? [agentId] : [];
  }).join('\n');
  // 并排着的几块:壳画的行(内层侧栏的话题)给「取消并排」认这一份(同会话页自己的行)。
  const splitKey = screenLayout.splitKeys.join('\n');
  // oneList: the desktop one list is mounted. The phone never mounts this sidebar, so the shell's shared components
  // (chat list, composer verbs, rail) read it to tell the desktop list from the phone.
  React.useEffect(
    () => publishSidebarChatView({ focusedChatId, groups: joinedGroups, split: splitKey ? splitKey.split('\n') : [],
      explainedErrors: explainedErrors ? explainedErrors.split('\n') : [], oneList: true }),
    [focusedChatId, joinedGroups, splitKey, explainedErrors]
  );

  return (
    <div
      ref={listRef}
      data-region="left-sidebar"
      className={cn(
        // 界面减法 #10: the zero rail keeps the shell's ground (no fill of its own); a line on its right
        // edge parts it from the content (#52).
        'relative flex h-full flex-col border-r border-border text-foreground-tertiary-muted transition-colors',
        // The left line, 14 in: the create button, the filter, the call bar, the list's avatars (gutter 8 + row padding 6)
        // and mine (the foot's 12 + 2 around it) all start on it.
        '[--sidebar-line:14px]',
        // 界面减法 #53 #69: a row is a 52px square block on the rail (padding 6 around its 40px avatar), 52 tall open, 6 apart; its
        // unread mark sits on the avatar's top-right corner (AvatarUnread) and the row has no end (no time, no muted bell). Its
        // text (name, preview) follows the open/close progress in sidebar-list-fold.css.
        '[&_[data-region=sidebar-scroll]_.gg-list-row]:mb-[6px] [&_[data-region=sidebar-scroll]_.gg-list-row]:h-(--sidebar-row-size) [&_[data-region=sidebar-scroll]_.gg-list-row]:!rounded-(--sidebar-row-radius) [&_[data-region=sidebar-scroll]_.gg-list-row]:!p-[6px] [&_[data-region=sidebar-scroll]_.gg-list-row-body]:!gap-0',
        // The selected name is semibold, the rest 14px regular, the preview line the caption size (the design's 12.5 is not on the type scale). `!`: the list row's own rules (.gg-list-row in
        // tokens.css) are outside the utilities layer, so a plain utility loses to them.
        '[&_[data-region=sidebar-scroll]_.gg-list-row-subtitle]:!text-[length:var(--font-caption)] [&_[data-region=sidebar-scroll]_.gg-list-row:not([data-selected])_.gg-list-row-title]:!font-normal [&_[data-region=sidebar-scroll]_.gg-list-row[data-selected]_.gg-list-row-title]:!font-semibold',
        '[&_[data-region=sidebar-scroll]_.gg-chat-row-muted]:hidden',
      )}
    >
      {/* The one-time bubble (C9) on the head comes up when the inner sidebar appears: a group or the sample. */}
      <RailHint list={listRef} />
      <SidebarOneListHead />
      <SidebarContainer className="min-h-0 w-full flex-1 border-r-0">
        <SidebarContent className="flex flex-col">
          <SidebarOneListTop collapsed={railed} onCreateAgent={handleNewSession} />
          <div ref={setCallSlot} data-call-slot="" data-compact={railLayout || undefined}
            className="h-0 shrink-0 overflow-hidden px-(--sidebar-line) has-[button]:h-13" />
          <div ref={setSelectionHead} data-sidebar-selection-head="" className="shrink-0 empty:hidden" />
          {!railLayout && <SidebarConversationFilters />}
          {/* @@@sidebar-single-scroller — the list's one scroll container, with one content layer in it: the chat list
              (ChatListPanel, @@@sidebar-chat-window) virtualises its lines against these two. It must be a **block**: as a
              flex column the content layer is shrunk to the container's height, scrollHeight collapses with it and the
              scrollbar never shows again. */}
          <div
            ref={paint.scrollRef}
            data-region="sidebar-scroll"
            style={{
              '--sidebar-row-clip': `url("#${paint.clipId}")`,
              '--sidebar-label-mask': `url("#${paint.labelId}")`,
              '--sidebar-row-size': `${ONE_LIST_ROW_SIZE_PX}px`,
              '--sidebar-row-radius': `${ONE_LIST_ROW_RADIUS_PX}px`,
            } as React.CSSProperties}
            // #2548 rows scrolling down fade out over the last 24px above the window's bottom edge instead of being cut off.
            // @@@sidebar-blank-drags-window - the list's blank space below its rows drags the window, as the head band above
            // does (yangchichi 11-24): the scroll box is a drag region and its one content layer opts out, gutters included,
            // so every row keeps its clicks, its HTML5 drag and the wheel. app-region is inherited, so the opt-out is on the
            // layer itself, ❌ on each row.
            // The list's gutters: 8 on both sides, open and on the rail, so the avatars stay put through the fold. The end one
            // is 4px of padding plus the scrollbar (tokens.css @@@scrollbar-autohide, it takes layout width), always reserved:
            // a list long enough to scroll otherwise moved its rows by 4 (yangchichi 11-24). They are variables on the scroll box,
            // ❌ padding classes: the content layer spans the same gutters (@@@sidebar-blank-drags-window).
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pl-(--sidebar-gutter) pr-(--sidebar-gutter-end) [--sidebar-gutter:8px] [--sidebar-gutter-end:4px] [scrollbar-gutter:stable] mask-b-from-[calc(100%-1.5rem)] [-webkit-app-region:drag]"
          >
            <div className="-ml-(--sidebar-gutter) -mr-(--sidebar-gutter-end) pl-(--sidebar-gutter) pr-(--sidebar-gutter-end) pt-[5px] [-webkit-app-region:no-drag]">
              <svg aria-hidden="true" width={0} height={0} className="pointer-events-none absolute">
                <defs>
                  <clipPath id={paint.clipId}>
                    <rect ref={paint.clip} width={SIDEBAR_MAX_WIDTH_PX} height={ONE_LIST_ROW_SIZE_PX} rx={ONE_LIST_ROW_RADIUS_PX} />
                  </clipPath>
                  <mask id={paint.labelId} maskContentUnits="objectBoundingBox" style={{ maskType: 'alpha' }}>
                    <rect ref={paint.label} width={1} height={1} />
                  </mask>
                </defs>
              </svg>
              <SidebarOneList />
              <SidebarOneListEmpty />
            </div>
          </div>
          <div ref={setSelectionFoot} className="shrink-0 empty:hidden" />
        </SidebarContent>
      </SidebarContainer>
      <SidebarOneListFoot />
    </div>
  );
});
