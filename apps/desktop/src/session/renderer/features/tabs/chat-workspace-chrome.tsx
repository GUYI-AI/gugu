import { useDndContext } from '@dnd-kit/core';
import { observer } from 'mobx-react-lite';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { PanelToggleIcon } from '@/components/PanelToggleIcon';
import { Maximize2, Minimize2 } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { cn } from '@renderer/utils/utils';
import { openPanelItem } from '../chats/chat-tabs/chat-layouts';
import { folderItem } from '../chats/chat-tabs/chat-panel-item';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { openChatWorkspaceNewTab } from './chat-workspace-new-tab';
import { useScreenBlock } from '@renderer/app/screen-block-context';
import { escapeIsFree } from '@shared/escape-is-free';
import { TabBarActionRow } from '@renderer/features/sessions/titlebar-actions';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { PaneProvider } from './pane-context';
import type { PaneLayoutStore } from './pane-layout-store';
import { TAB_STRIP_NARROW_PX, TabBar, TabStripShell } from './tab-bar';
import { CHAT_TOOL_COMPACT_HEADER_MAX_WIDTH_PX } from './chat-tool-geometry';
import { ChatWorkspaceTabContext } from './chat-workspace-context';
import type { CutEdge, CutEdgeRelay } from './chat-workspace-edge';
import { PANEL_LANDED_PX } from '@renderer/lib/layout/panel-track';

export type ChatWorkspaceChromeProps = {
  actions: ReactNode;
  addTab: ReactNode;
  leading?: ReactNode;
  reserveShellRestoreLane?: boolean;
  leadingReservePx?: number;
  embedded?: boolean;
};

/** The bar the capsule floats in (设计稿 .capbar): 56 high, the card's own white, the capsule centred in it. */
const CAPSULE_BAR_STYLE = { '--tab-strip-height': '56px', '--tab-strip-inset-start': '0px', '--tab-strip-inset-end': '0px', '--tab-strip': 'var(--bg)', '--color-tab-strip': 'var(--bg)' } as CSSProperties;

export const ChatWorkspaceChrome = observer(function ChatWorkspaceChrome({
  layout, edge, actions, addTab, leading, reserveShellRestoreLane, leadingReservePx, embedded = false,
}: ChatWorkspaceChromeProps & { layout: PaneLayoutStore; edge?: CutEdgeRelay }) {
  const { translate } = useSessionMessages();
  const panes = layout.chatWorkspacePanes;
  const mode = layout.chatWorkspaceMode;
  const { focused } = useScreenBlock();
  const dragging = useDndContext().active !== null;
  const header = useRef<HTMLDivElement>(null);
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => {
      const workspace = header.current?.closest('[data-chat-tool-workspace]');
      if (!workspace || !focused) return false;
      const target = element?.isConnected ? element : workspace.ownerDocument.activeElement;
      const from = target?.closest('[data-chat-tool-workspace]');
      return embedded ? from === workspace : !from || from === workspace;
    },
    getCommands: () => {
      if (!layout.mainGroup.pane.registry.has('browser')) return [];
      const open = () => { openChatWorkspaceNewTab(layout); };
      const place = layout.mainGroup.pane.ctx.place;
      return [
        { id: 'session.openAddMenu', execute: open },
        ...(place?.kind === 'chat' ? [
          { id: 'session.openBrowser' as const, execute: open },
          { id: 'session.sidebarFiles' as const, execute: () => { openPanelItem(place.chatId, folderItem()); } },
        ] : []),
      ];
    },
  });
  useEffect(() => {
    if (!focused || dragging || mode !== 'full') return;
    const workspace = header.current?.closest('[data-chat-tool-workspace]');
    const ownerDocument = workspace?.ownerDocument;
    if (!ownerDocument || !workspace) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || ownerDocument.fullscreenElement || ownerDocument.documentElement.hasAttribute('data-gugu-dragging') || !escapeIsFree(event.target)) return;
      const target = event.target instanceof Element ? event.target : ownerDocument.activeElement;
      const from = target?.closest('[data-chat-tool-workspace]');
      if (embedded ? from !== workspace : from && from !== workspace) return;
      event.preventDefault();
      layout.setChatToolLayout('split');
    };
    ownerDocument.addEventListener('keydown', keyDown, true);
    return () => ownerDocument.removeEventListener('keydown', keyDown, true);
  }, [dragging, embedded, focused, layout, mode]);
  const chatColumn = useRef<HTMLDivElement>(null);
  const toolColumn = useRef<HTMLDivElement>(null);
  // Divided, whether the conversation strip is narrow at rest: its look follows its width at rest, ❌ the width drawn mid-move.
  // Only narrow or not is kept: a width would be a new value on every frame of a move or a drag, a render each, and each render
  // reads the workspace's style again (the layout effect below).
  const [chatRestNarrow, setChatRestNarrow] = useState<boolean>();
  const tools = panes?.tools;
  // The tools on their way off (hidden): their tabs leave with their page (@@@leaving-panes), ❌ before it.
  const leaving = mode === 'hidden' && !!tools && !layout.narrow && layout.isPaneShown(tools.paneId);
  const divided = (mode === 'split' || leaving) && !!tools && !layout.narrow;
  const toolsFirst = divided && layout.groups[0] === tools;
  // Side by side with the tools on the right, the conversation and the tools are two cards (index.css): each card gives half
  // the gutter out of its slot, and the conversation's slot ends in the divider's pixel.
  const toolCard = !!layout.chatToolCardPaneId;
  // @@@strip-on-track: divided, the strip's columns are placed on the root cut's first edge as it is drawn. The tools' tabs
  // are laid out as their page beneath is (PanelTrack's slots and fill): coming from or going to nothing, at their open
  // width on the moving edge, clipped by the strip; between two open widths, at the width drawn, so the strip is its card's
  // in every frame (❌ the wider end's: its far end, the + and the row's buttons, would sit past the card until it lands).
  // The conversation column ends on the edge, its look (narrow or not) that of its width at rest.
  useLayoutEffect(() => {
    const chatNode = chatColumn.current;
    const toolNode = toolColumn.current;
    const workspace = header.current?.closest<HTMLElement>('[data-chat-tool-workspace]');
    const halfGap = workspace ? parseFloat(getComputedStyle(workspace).getPropertyValue('--chat-card-half-gap')) || 0 : 0;
    // The conversation's card body (pane-tree-view's [data-chat-card]) closes its right gap with its head.
    const chatCard = workspace ? [...workspace.querySelectorAll<HTMLElement>('[data-chat-card]')].find((card) => card.closest('[data-chat-tool-workspace]') === workspace) : undefined;
    const place = ({ drawn, from, to, extent }: CutEdge) => {
      // The tools on the right start where the edge is drawn; held open, where it is when they are widest.
      const toolsStart = Math.max(from, to) > extent - PANEL_LANDED_PX ? Math.min(from, to) : drawn;
      if (toolsFirst) {
        const open = Math.min(from, to) < PANEL_LANDED_PX ? Math.max(from, to) : drawn;
        if (toolNode) Object.assign(toolNode.style, { left: `${drawn - open}px`, width: `${open}px` });
        if (chatNode) chatNode.style.marginInlineStart = `${drawn}px`;
        setChatRestNarrow(extent - open < TAB_STRIP_NARROW_PX);
      } else if (toolCard) {
        // @@@card-head-width - the cards' heads ride the same edge as their bodies, in the same frame (the edge is written as
        // the track draws the slots): the conversation's head ends where its card does (its slot less the divider's pixel —
        // none is drawn while the tools leave — and its right gap), the tools' strip starts where their card does.
        // The conversation's right gap is half the gutter, ❌ more than the tools have left: as they come on or go off the
        // track it closes with them, so the card meets the one-card surface without a jump.
        // Written on the two cards themselves, ❌ as an inherited variable on the workspace: that restyled every element of
        // the conversation in the first frames of the slide, while the gap opens (owner 11-26「刚弹出来一点点的那一瞬间卡顿」).
        const divider = leaving ? 0 : 1;
        const gap = Math.max(0, Math.min(halfGap, extent - drawn - divider));
        for (const card of [chatNode, chatCard]) if (card) card.style.marginRight = `${gap}px`;
        if (chatNode) chatNode.style.flex = `0 0 ${drawn - divider - gap}px`;
        if (toolNode) Object.assign(toolNode.style, { left: `${drawn - 1}px`, width: `calc(100% - ${toolsStart}px - var(--chat-card-half-gap))` });
        setChatRestNarrow(Math.min(from, to) < TAB_STRIP_NARROW_PX);
      } else {
        if (chatNode) chatNode.style.flex = `0 1 ${drawn}px`;
        if (toolNode) Object.assign(toolNode.style, { left: `${drawn}px`, width: `calc(100% - ${toolsStart}px)` });
        setChatRestNarrow(Math.min(from, to) < TAB_STRIP_NARROW_PX);
      }
    };
    // The gap goes with this run (the next one writes its own): the card may have lost [data-chat-card] by then.
    if (divided && edge) {
      const detach = edge.attach(place);
      return () => { detach(); for (const card of [chatNode, chatCard]) card?.style.removeProperty('margin-right'); };
    }
    if (chatNode) Object.assign(chatNode.style, { flex: '', marginInlineStart: '' });
    if (toolNode) Object.assign(toolNode.style, { left: '', width: '' });
    setChatRestNarrow(undefined);
    return undefined;
    // Run again when what is placed changes (the columns, the card, the side the tools are on), ❌ on every render: each run
    // reads the workspace's style, which mid-move or mid-drag restyled the page in the middle of the frame.
  }, [edge, panes, tools, mode, layout.narrow, divided, toolsFirst, toolCard, leaving]);
  if (!panes || !mode) return null;
  const { chat } = panes;
  const tab = chat.pane.resolvedTabs.find(({ tabId }) => tabId === layout.primaryChatTabId);
  const Title = tab && chat.pane.registry.has(tab.kind) ? chat.pane.registry.get(tab.kind).TabBarItem : null;
  const full = mode === 'full';
  const toolsShown = full || mode === 'split' || leaving;
  const sharedStrip = full || mode === 'split' && layout.narrow;
  // Narrow with the tools shown: the wide view stacked. The conversation keeps its own head (the capsule row, its buttons) and
  // the tools' strip — only their tabs, as on their card — goes under it; one page shows at a time, and the capsule is the
  // conversation's: pressing it while a tool shows brings the conversation back. Being narrow takes no vertical part away.
  const stacked = mode === 'split' && layout.narrow;
  const chatActive = layout.activePaneId === chat.paneId;
  const leadingProps = { leadingSlot: leading, reserveShellRestoreLane, leadingReservePx };
  // The capsule row (no tools shown beside it, also while they go off; nothing merged): every button floats at its top right,
  // the block's and the view's in one row.
  const floating = !full && (mode !== 'split' || stacked);

  const conversationTab = tab && Title ? <PaneProvider group={chat} passive isFocusedPane={chatActive}>
    <ChatWorkspaceTabContext.Provider value={{ role: 'conversation', layout }}>
      <Title tab={{ ...tab, pairRole: undefined, isActive: sharedStrip ? chatActive : tab.isActive }} host={chat.pane} ctx={chat.pane.ctx} />
    </ChatWorkspaceTabContext.Provider>
  </PaneProvider> : null;
  const chatTitle = (!sharedStrip || stacked) && (
    // 第 16 版 #8:对话自己的那条页签条只剩一颗浮动胶囊(设计稿 .capbar 56 高 / .capsule 居中);在工具旁边它仍是这颗胶囊,❌ 页签。
    // Beside the tools as a card its width is placed on the cut's edge (place, above); else it fills the row.
    <div ref={chatColumn} data-chat-workspace-chat-header="" data-chat-card-head={toolCard ? '' : undefined}
      data-chat-conversation-shown={stacked ? String(chatActive) : undefined}
      onClickCapture={stacked && !chatActive ? (event) => {
        if (!(event.target instanceof Element) || !event.target.closest('[data-chat-workspace-title]')) return;
        event.preventDefault();
        event.stopPropagation();
        layout.showChatWorkspaceConversation();
      } : undefined}
      className={toolCard ? 'min-w-0 flex-none' : 'min-w-0 flex-1'} style={CAPSULE_BAR_STYLE}>
      <PaneProvider group={chat} passive isFocusedPane={layout.activePaneId === chat.paneId}>
        <ChatWorkspaceTabContext.Provider value={{ role: 'capsule', layout }}>
          <TabStripShell {...(!toolsFirst ? leadingProps : {})} actionsSlot={floating ? undefined : actions} restNarrow={divided ? chatRestNarrow : undefined}>
            {tab && Title ? <Title tab={tab} host={chat.pane} ctx={chat.pane.ctx} /> : null}
          </TabStripShell>
        </ChatWorkspaceTabContext.Provider>
      </PaneProvider>
    </div>
  );
  const show = translate('tabs.showToolTabs');
  const hide = translate('tabs.hideToolTabs');
  const tabsVisible = mode === 'split';
  const toggleLabel = tabsVisible ? hide : show;
  const exit = translate('tabs.exitToolFullView');
  const maximize = translate('tabs.enterToolFullView');
  const actionRow = (
    <TabBarActionRow>
      {mode === 'empty' && <PaneProvider group={chat} passive isFocusedPane>{addTab}</PaneProvider>}
      {tabsVisible && tools && !sharedStrip && (
        <Button size="icon-sm" variant="ghost" title={maximize} aria-label={maximize} onClick={() => layout.setChatToolLayout('full')}>
          <Maximize2 className="size-3.5" />
        </Button>
      )}
      {tools && (tabsVisible || mode === 'hidden') && (
        <Button size="icon-sm" variant="ghost" title={toggleLabel} aria-label={toggleLabel} aria-pressed={tabsVisible}
          onClick={() => layout.setChatToolLayout(tabsVisible ? 'hidden' : 'split')}>
          <PanelToggleIcon side="right" open={tabsVisible} className="size-3.5" />
        </Button>
      )}
      {full && (
        <Button size="sm" variant="ghost" className="gap-1 text-xs" title={exit} aria-label={exit} onClick={() => layout.setChatToolLayout('split')}>
          {/* Narrow: icon only, like the tab strip's own exit (index.css), so the conversation and page tabs keep their names. */}
          <Minimize2 className="size-3.5" />{(layout.dimensions?.width ?? Infinity) >= CHAT_TOOL_COMPACT_HEADER_MAX_WIDTH_PX && exit}
        </Button>
      )}
    </TabBarActionRow>
  );
  const toolTabs = toolsShown && tools && (
    <div ref={toolColumn} className={divided ? 'absolute inset-y-0 flex' : 'flex min-w-0 flex-1'} data-chat-tool-strip={divided || stacked ? '' : undefined}>
      <div className="min-w-0 flex-1">
        <PaneProvider group={tools} passive isFocusedPane={!sharedStrip || !chatActive}>
          <ChatWorkspaceTabContext.Provider value={{ role: 'tool', layout }}>
            <TabBar toolsOnly tabTrailingSlot={addTab}
              leadingTabsSlot={sharedStrip && !stacked ? conversationTab : undefined}
              selectedTabId={sharedStrip ? chatActive ? tab?.tabId : tools.pane.resolvedActiveTabId : undefined}
              {...(toolsFirst || sharedStrip && !stacked ? leadingProps : {})} />
          </ChatWorkspaceTabContext.Provider>
        </PaneProvider>
      </div>
      {/* Only while the tools are shown: hidden, they are on their way off and the buttons are already the header's. */}
      {toolCard && mode === 'split' && actionRow}
    </div>
  );
  return (
    <div ref={header} className={sharedStrip && !stacked ? 'flex min-w-0 shrink-0 bg-tab-strip' : 'relative flex min-w-0 shrink-0'} data-chat-workspace-header={mode}
      data-chat-tool-cards={toolCard ? '' : undefined} data-chat-tool-shared={toolsShown && sharedStrip && !stacked ? '' : undefined}
      data-chat-tool-stacked={stacked ? '' : undefined}>
      {/* Clipped (the tools' tabs ride their page in from the edge); the cards' half-pixel rings may show past it. */}
      <div className={cn('flex min-w-0 flex-1', stacked && 'flex-col', divided && 'relative overflow-clip', toolCard && '[overflow-clip-margin:1px]')}>
        {toolsFirst && toolTabs}
        {chatTitle}
        {!toolsFirst && toolTabs}
      </div>
      {/* The conversation's own head (no tools beside it) is the capsule row: its buttons — the block's, then the view's —
          float at the top right as one row and take no width, so the capsule centres on the whole card. Beside tools or
          merged into one strip they share the row. The tools going off (hidden, still on the track) take their strip with them
          but not these buttons: they are the header's from the frame the tools are hidden, ❌ after they land. */}
      {floating ? <div ref={measureFloatingActions} className={cn('absolute right-0 flex', stacked ? 'top-0 h-14' : 'inset-y-0')} data-chat-capsule-actions="">
        <div className="flex [--tabbar-actions-edge-gap:0px]">{actions}</div>{actionRow}
      </div> : !toolCard && actionRow}
    </div>
  );
});

/**
 * The capsule row's floating buttons take no width, so the capsule centred on the card could run under them in a narrow
 * block. Their width is written on the header (--capsule-actions-lane); the capsule's layer keeps that much clear on its right
 * (index.css .conversation-capsule-layer): centred while there is room, never under a button.
 */
function measureFloatingActions(row: HTMLDivElement | null): (() => void) | undefined {
  const header = row?.closest<HTMLElement>('[data-chat-workspace-header]');
  if (!row || !header || typeof ResizeObserver === 'undefined') return undefined;
  const write = () => header.style.setProperty('--capsule-actions-lane', `${row.getBoundingClientRect().width}px`);
  write();
  const observer = new ResizeObserver(write);
  observer.observe(row);
  return () => {
    observer.disconnect();
    header.style.removeProperty('--capsule-actions-lane');
  };
}
