import { CONVERSATION_CAPSULE_CLASS, CONVERSATION_CAPSULE_LAYER_CLASS } from '../../tabs/tab-bar/conversation-capsule';
import { CapsuleHalo } from '../../tabs/tab-bar/capsule-halo';
import { OwnedAgentChatBoundary } from '../owned-agent-chat-boundary';
import { DndContext } from '@dnd-kit/core';
import { observer } from 'mobx-react-lite';
import { makesPaneCurrent } from '../../tabs/pane-activation';
import { useContext, useEffect, useMemo, type ReactNode, type ComponentProps } from 'react';
import { screenLayout } from '@renderer/app/screen-layout';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { auxLeadingReserve } from '@renderer/app/aux-window-chrome';
import { openChatTabInWindow, revealTabWindow } from '@renderer/app/screen-layout-actions';
import { ChatPartSlot } from '@renderer/lib/chat-slot';
import { edgeFirst, PANE_EDGES, PaneEdgeDropZones } from '@renderer/features/tabs/pane-edge-drop';
import { useTabDrag } from '@renderer/features/tabs/use-tab-drag';
import { PaneContent } from '@renderer/features/tabs/pane-content';
import { PaneProvider } from '@renderer/features/tabs/pane-context';
import { TabDragOverlay } from '@renderer/features/tabs/tab-bar/tab-drag-preview';
import { registerRegionPane } from '@renderer/app/keyboard-regions';
import { PaneLayoutProvider } from '@renderer/features/tabs/pane-layout-context';
import { SplitPaneHotkey, TabBarAddMenu } from '@renderer/features/sessions/tab-bar-actions';
import type { TabHost } from '@renderer/features/tabs/core/tab-host';
import type { ResolvedTab } from '@renderer/features/tabs/core/tab-provider';
import { PaneTreeView } from '@renderer/features/tabs/pane-tree-view';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { TabTitle } from '@renderer/features/tabs/tab-bar/tab-title';
import { ContextMenu } from '@/components/ui/Menu';
import { ChatWorkspaceNewTab } from '@renderer/features/tabs/chat-workspace-new-tab';
import { ChatWorkspaceTabContext } from '@renderer/features/tabs/chat-workspace-context';
import { chatLayoutOf } from './chat-layouts';
import { CHAT_TAB_KIND, ChatTabHostContext, type ChatTabHost } from './chat-tab-providers';

/**
 * A chat's block (gugu-dev#181: a project's group, a chat ⌘-clicked beside a task): one strip on the task's engine —
 * the chat first, then what is open beside it (the folder, Apps, files) — and below it the chat with what
 * pairs with it, left or right, above or below (spec session-page「并排」): drag a tab to an edge, its menu's 「向右分 /
 * 向下分」, ⌘\; 「拆开」 and either fills the block. The shell draws each tab's content into the slot left for it.
 */
const LegacyChatPanes = observer(function LegacyChatPanes({
  chatId,
  blockId,
  chip,
  body,
  actionsSlot,
  reserveShellRestoreLane,
  embedded = false,
}: Pick<ChatTabHost, 'chip' | 'body'> & {
  chatId: string;
  blockId?: string;
  embedded?: boolean;
  /** The strip's far end: the chat's icons (search, folder, members). */
  actionsSlot: ReactNode;
  reserveShellRestoreLane?: boolean;
}) {
  const layout = chatLayoutOf(chatId);
  // In a window of its own (aux-window-host): that window is its block — focused with it, its strip clear of the traffic lights.
  const place = useScreenBlock();
  const blockFocused = place.windowId ? place.focused : screenLayout.focusedBlockId === blockId;
  const leadingReservePx = place.windowId ? auxLeadingReserve() : undefined;
  const host = useMemo<ChatTabHost>(() => ({ chip, body }), [chip, body]);
  // 页签右键「在新窗口打开」:除了这个对话自己那一枚,哪一枚都能单独成窗(和任务里的附页一样);它在窗里 = 把窗提到前面。
  useEffect(() => {
    layout.setWindowOpener((tabId) => (layout.groups.find(({ pane }) => pane.entries.has(tabId))?.pane.entries.get(tabId)?.kind === CHAT_TAB_KIND ? null : () => openChatTabInWindow(chatId, layout, tabId)));
    layout.setWindowRevealer(revealTabWindow);
    return () => {
      layout.setWindowOpener(null);
      layout.setWindowRevealer(null);
    };
  }, [layout, chatId]);
  const drag = useTabDrag({
    layout,
    // Out of the window, any but the chat's own tab opens in a window of its own.
    openWindow: (tabId) => (layout.groups.find(({ pane }) => pane.entries.has(tabId))?.pane.entries.get(tabId)?.kind === CHAT_TAB_KIND ? null : (at) => openChatTabInWindow(chatId, layout, tabId, at)),
  });
  const dragging = drag.dragging;
  const addTab = embedded
    ? <TabBarAddMenu chatId={chatId} />
    : <ChatPartSlot chatId={chatId} part="tabs" className="flex h-full items-center" />;
  return (
    <ChatTabHostContext.Provider value={host}>
      <PaneLayoutProvider paneLayout={layout}>
        <DndContext sensors={drag.sensors} collisionDetection={edgeFirst} onDragStart={drag.onDragStart} onDragEnd={drag.onDragEnd} onDragCancel={drag.onDragCancel}>
          <PaneTreeView layout={layout} chatChrome={{
            actions: actionsSlot,
            addTab: <ChatWorkspaceNewTab layout={layout} />,
            reserveShellRestoreLane,
            leadingReservePx,
            embedded,
          }} renderPane={(paneId, first, last, part) => {
            const group = layout.groups.find((candidate) => candidate.paneId === paneId)!;
            const focused = !embedded && blockFocused && layout.activePaneId === paneId;
            const strip = { tabFrameStart: first, tabTrailingSlot: addTab, actionsSlot: last ? actionsSlot : undefined, reserveShellRestoreLane: first && reserveShellRestoreLane, leadingReservePx: first ? leadingReservePx : undefined };
            if (part === 'bar') return <PaneProvider group={group} isFocusedPane={focused} passive><PaneContent part="bar" {...strip} /></PaneProvider>;
            const edges = dragging === null ? [] : PANE_EDGES.filter((edge) => layout.allowsTabEdgeDrop(paneId, dragging, edge));
            // This React tree owns the pane shell and its blank space; portaled content owns its input in ChatPaneContent.
            return <PaneProvider group={group} isFocusedPane={focused}>
              <SplitPaneHotkey chatLayout={layout} />
              <div className="h-full min-h-0 min-w-0" data-pane-cell={paneId} data-chat-panes={chatId} ref={(cell) => registerRegionPane(cell!, () => layout.setActiveGroup(paneId))} onPointerDown={(event) => { if (makesPaneCurrent(event.target)) layout.setActiveGroup(paneId); }}>
                <PaneContent part={part} {...strip} contentOverlay={edges.length ? <PaneEdgeDropZones paneId={paneId} edges={edges} /> : null} />
              </div>
            </PaneProvider>;
          }} />
          <TabDragOverlay />
        </DndContext>
      </PaneLayoutProvider>
    </ChatTabHostContext.Provider>
  );
});

/**
 * The chat's own tab: the chat (or its project) by name, never closed, not dragged — the strip's first, as a task's
 * conversation. Paired, it joins the other tab as one (its 「拆开」 on the line between them when it is the right one).
 */
export const ChatTabChip = observer(function ChatTabChip({
  tab,
  host,
  focused,
  label,
  iconSlot,
  labelSlot,
  menu,
  ...data
}: {
  tab: ResolvedTab;
  host: TabHost;
  focused: boolean;
  label: string;
  /** The conversation's face (ChatBlockHead draws it here): as a tab it is the tab's icon, sized and spaced like any other's. */
  iconSlot?: ReactNode;
  labelSlot?: ReactNode;
  /** The block's available chat or project actions; absent when there are none. */
  menu: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  const workspace = useContext(ChatWorkspaceTabContext);
  const workspaceRole = workspace?.role;
  if (workspaceRole === 'capsule') {
    // 第 16 版 #8:对话卡片顶上只剩这一颗胶囊;名字由 ChatBlockHead 画进 labelSlot(点它出名片),胶囊里不放头像。
    // The name's trigger fills the whole capsule (slot stretched, title flex-1), so a click anywhere on it opens the card,
    // ❌ only on the text (a short name in the capsule's minimum width left its sides dead).
    return (
      // 按整张卡居中(设计稿 .capbar):相对页签条的 padding box 绝对居中。
      <div className={CONVERSATION_CAPSULE_LAYER_CLASS} {...data}>
        <div className={`${CONVERSATION_CAPSULE_CLASS} pointer-events-auto !px-0 [&_[data-chat-block-title]]:flex-1 [&_[data-chat-block-title]]:px-4 [&_[data-chat-block-title]]:justify-center [&>[data-chat-part]]:self-stretch`} data-chat-workspace-title="">
          {labelSlot ?? <span className="truncate" title={label}>{label}</span>}
          {labelSlot && <CapsuleHalo key={tab?.tabId} />}
        </div>
      </div>
    );
  }
  if (workspaceRole === 'title') {
    return (
      <div className="flex h-full min-w-0 flex-1 items-center gap-1" data-chat-workspace-title="" {...data}>
        <div className="flex min-w-0 flex-1 items-center gap-1 px-1 text-sm font-medium">
          {iconSlot}{labelSlot ?? <span className="truncate" title={label}>{label}</span>}
        </div>

      </div>
    );
  }
  // A tab like any other: its face is the tab's icon and its name the tab's title (TabChip's own preSlot and TabTitle), so the
  // icon's size, the gap and the unselected title's dimming are the ones every tab has, ❌ the head's.
  const isFocusedPane = focused && (tab.isFocused ?? true);
  const chip = <TabChip
    isActive={tab.isActive} isFocusedPane={isFocusedPane} pairRole={tab.pairRole} preSlot={iconSlot}
    label={label} labelSlot={labelSlot ? <TabTitle isActive={tab.isActive} isFocusedPane={isFocusedPane} className="min-w-0 flex-1 p-0" toolTabTitle>{labelSlot}</TabTitle> : undefined}
    onClick={() => workspaceRole === 'conversation' ? workspace!.layout.showChatWorkspaceConversation() : host.setActiveTab(tab.tabId)}
    onKeyDown={(event) => { if (workspaceRole === 'conversation' && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); workspace!.layout.showChatWorkspaceConversation(); } }}
  />;
  return (
    <TabSlot data-tabid={tab.tabId} data-tab-pair={tab.pairRole} data-chat-workspace-conversation-tab={workspaceRole === 'conversation' ? '' : undefined} {...data}>
      {/* The conversation's tab: its right click is the conversation's card (ChatBlockHead), ❌ a menu of its own as well. */}
      {menu && workspaceRole !== 'conversation' ? <ContextMenu.Root>
        <ContextMenu.Trigger className="flex h-full w-full min-w-0">{chip}</ContextMenu.Trigger>
        <ContextMenu.Content finalFocus={false}>{menu}</ContextMenu.Content>
      </ContextMenu.Root> : chip}
    </TabSlot>
  );
});

/** No legacy pane or resource slots are created for an owned-agent conversation. */
export function ChatPanes(props: ComponentProps<typeof LegacyChatPanes>) {
  return <OwnedAgentChatBoundary chatId={props.chatId}><LegacyChatPanes {...props} /></OwnedAgentChatBoundary>;
}
