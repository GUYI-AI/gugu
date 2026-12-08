import { useDndContext } from '@dnd-kit/core';
import { observer } from 'mobx-react-lite';
import {
  useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import { SurfaceBox } from '@renderer/lib/layout/place-in';
import { onPanelRest, panelRest } from '@renderer/lib/layout/panel-track';
import { PanelToggleIcon } from '@/components/PanelToggleIcon';
import { Maximize2, Minimize2 } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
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
import { isDom } from '@shared/dom-realm';

export type ChatWorkspaceChromeProps = {
  actions: ReactNode;
  addTab: ReactNode;
  reserveShellRestoreLane?: boolean;
  leadingReservePx?: number;
  embedded?: boolean;
};

/** The bar the capsule floats in (设计稿 .capbar): 56 high, the card's own white, the capsule centred in it. */
const CAPSULE_BAR_STYLE = { '--tab-strip-height': '56px', '--tab-strip-inset-start': '0px', '--tab-strip-inset-end': '0px', '--tab-strip': 'var(--bg)', '--color-tab-strip': 'var(--bg)' } as CSSProperties;

export const ChatWorkspaceChrome = observer(function ChatWorkspaceChrome({
  layout, heads, inCells, park, anchor, composerBox, actions, addTab, reserveShellRestoreLane, leadingReservePx,
  embedded = false,
}: ChatWorkspaceChromeProps & {
  layout: PaneLayoutStore;
  /** The strip's two columns' hosts (@@@placed-surface), and whether pane-tree-view shows them heading their cells. */
  heads: { chat: HTMLElement; tools: HTMLElement };
  inCells: boolean;
  // where the hosts wait while no box shows them; the hooks below find the workspace from it
  park: RefObject<Element | null>;
  anchor: string; // the workspace's box, as a CSS anchor
  /** The full view's composer box as it is drawn and goes (FullViewComposerContext). */
  composerBox: (box: HTMLElement | null) => void;
}) {
  const { translate } = useSessionMessages();
  const panes = layout.chatWorkspacePanes;
  const mode = layout.chatWorkspaceMode;
  const { focused } = useScreenBlock();
  const dragging = useDndContext().active !== null;
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => {
      const workspace = park.current?.closest('[data-chat-tool-workspace]');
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
    const workspace = park.current?.closest('[data-chat-tool-workspace]');
    const ownerDocument = workspace?.ownerDocument;
    if (!ownerDocument || !workspace) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || ownerDocument.fullscreenElement || ownerDocument.documentElement.hasAttribute('data-gugu-dragging') || !escapeIsFree(event.target)) return;
      const target = isDom(event.target, 'Element') ? event.target : ownerDocument.activeElement;
      const from = target?.closest('[data-chat-tool-workspace]');
      if (embedded ? from !== workspace : from && from !== workspace) return;
      event.preventDefault();
      layout.setChatToolLayout('split');
    };
    ownerDocument.addEventListener('keydown', keyDown, true);
    return () => ownerDocument.removeEventListener('keydown', keyDown, true);
  }, [dragging, embedded, focused, layout, mode]);
  const chatColumn = useRef<HTMLDivElement>(null);
  // Through a move the conversation strip keeps one look (narrow or not): that of the narrower end, ❌ the width drawn.
  // Only narrow or not is kept: a width would be a new value, and a render, on every frame of a drag.
  const [chatRestNarrow, setChatRestNarrow] = useState<boolean>();
  const tools = panes?.tools;
  // The tools on their way off (hidden): their tabs leave with their page (@@@leaving-panes), ❌ before it.
  const leaving = mode === 'hidden' && !!tools && !layout.narrow && layout.isPaneShown(tools.paneId);
  const divided = (mode === 'split' || leaving) && !!tools && !layout.narrow;
  const toolsFirst = divided && layout.groups[0] === tools;
  // Side by side with the tools on the right, the conversation and the tools are the two halves of one card (index.css): the
  // conversation's slot ends in the divider's pixel, the line between them.
  const toolCard = !!layout.chatToolCardPaneId;
  const full = mode === 'full';
  // @@@strip-in-cells — the strip's columns are rendered once each, into hosts: side by side each is the head of its
  // pane's cell, laid out, clipped and faded with the page beneath it; in the tools' full view the tools' strip is the row
  // above the pages.
  useLayoutEffect(() => {
    const column = chatColumn.current;
    if (!column || !divided) return setChatRestNarrow(undefined);
    const read = () => {
      const to = panelRest.get(column.closest('[data-panel-slot], [data-panel-fill]') ?? column);
      setChatRestNarrow(to && Math.min(to.rest, to.rest - to.grow) < TAB_STRIP_NARROW_PX);
    };
    return onPanelRest(column, read);
  }, [divided, inCells]);
  if (!panes || !mode) return null;
  const { chat } = panes;
  const tab = chat.pane.resolvedTabs.find(({ tabId }) => tabId === layout.primaryChatTabId);
  const Title = tab && chat.pane.registry.has(tab.kind) ? chat.pane.registry.get(tab.kind).TabBarItem : null;
  const toolsShown = full || mode === 'split' || leaving;
  // One page at a time with the tools shown (their full view, or narrow): the conversation and the tools share one strip,
  // the conversation's tab leading it (第 16 版 convTab, owner 11-23); else the conversation's capsule and the tools' strip.
  const sharedStrip = full || mode === 'split' && layout.narrow;
  const chatActive = layout.activePaneId === chat.paneId;
  const leadingProps = { frameStart: true, reserveShellRestoreLane, leadingReservePx };
  // The capsule row (no tools shown beside it, also while they go off; nothing merged): every button floats at its top right,
  // the block's and the view's in one row.
  const floating = !full && mode !== 'split';

  const conversationTab = tab && Title ? <PaneProvider group={chat} passive isFocusedPane={chatActive}>
    <ChatWorkspaceTabContext.Provider value={{ role: 'conversation', layout }}>
      <Title tab={{ ...tab, pairRole: undefined, isActive: sharedStrip ? chatActive : tab.isActive }} host={chat.pane} ctx={chat.pane.ctx} />
    </ChatWorkspaceTabContext.Provider>
  </PaneProvider> : null;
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
    </TabBarActionRow>
  );
  const exitButton = (
    <Button size="sm" variant="ghost" className="gap-1 rounded-full text-xs" title={exit} aria-label={exit} onClick={() => layout.setChatToolLayout('split')}>
      {/* Narrow: icon only, so the page's own pills keep their room. */}
      <Minimize2 className="size-3.5" />{(layout.dimensions?.width ?? Infinity) >= CHAT_TOOL_COMPACT_HEADER_MAX_WIDTH_PX && exit}
    </Button>
  );
  const chatTitle = !sharedStrip && (
    // 第 16 版 #8:对话自己的那条页签条只剩一颗浮动胶囊(设计稿 .capbar 56 高 / .capsule 居中);在工具旁边它仍是这颗胶囊,❌ 页签。
    <div ref={chatColumn} data-chat-workspace-chat-header="" data-chat-card-head={toolCard ? '' : undefined}
      className="flex min-w-0 flex-1" style={CAPSULE_BAR_STYLE}>
      <div className="min-w-0 flex-1">
      <PaneProvider group={chat} passive isFocusedPane={layout.activePaneId === chat.paneId}>
        <ChatWorkspaceTabContext.Provider value={{ role: 'capsule', layout }}>
          <TabStripShell
            {...(!toolsFirst ? leadingProps : {})}
            actionsSlot={floating ? undefined : <div ref={measureCapsuleActions} className="flex">{actions}</div>}
            restNarrow={divided ? chatRestNarrow : undefined}
          >
            {tab && Title ? <Title tab={tab} host={chat.pane} ctx={chat.pane.ctx} /> : null}
          </TabStripShell>
        </ChatWorkspaceTabContext.Provider>
      </PaneProvider>
      </div>
      {/* The row's buttons close the last column: the tools' strip, or with the tools on the left this one. */}
      {toolsFirst && mode === 'split' && actionRow}
      {/* The capsule row's buttons float and take no width, so the capsule centres on the whole card. Pinned to the
          workspace's corner, ❌ this cell's: they are there from the frame the tools are hidden, ❌ after the tools
          land. */}
      {floating && <div
        ref={measureCapsuleActions}
        className="z-10 flex"
        style={{
          position: 'fixed', positionAnchor: anchor, top: 'anchor(top)', right: 'anchor(right)',
          height: 'var(--tab-strip-height)'
        } as CSSProperties}
        data-chat-capsule-actions=""
      >
        <div className="flex [--tabbar-actions-edge-gap:0px]">{actions}</div>{actionRow}
      </div>}
    </div>
  );
  // The tools' full view has no strip: the page fills the card, the way out and the composer float over it (@@@full-view-float).
  const toolTabs = toolsShown && !full && tools && (
    <div className="flex min-w-0 flex-1" data-chat-tool-strip="">
      <div className="min-w-0 flex-1">
        <PaneProvider group={tools} passive isFocusedPane={!sharedStrip || !chatActive}>
          <ChatWorkspaceTabContext.Provider value={{ role: 'tool', layout }}>
            <TabBar toolsOnly tabTrailingSlot={addTab}
              leadingTabsSlot={sharedStrip ? conversationTab : undefined}
              selectedTabId={sharedStrip ? chatActive ? tab?.tabId : tools.pane.resolvedActiveTabId : layout.isPaneShown(tools.paneId) ? undefined : tab?.tabId}
              {...(toolsFirst || sharedStrip ? leadingProps : {})} />
          </ChatWorkspaceTabContext.Provider>
        </PaneProvider>
      </div>
      {/* Only while the tools are shown: hidden, they are on their way off and the buttons are already the header's.
          A narrow split's one shared strip ends with them too: no other row is drawn there. */}
      {(divided && !toolsFirst || sharedStrip) && mode === 'split' && actionRow}
    </div>
  );
  return (
    <>
      {full && <FullViewFloat anchor={anchor} park={park} composerBox={composerBox}>{actions}{exitButton}</FullViewFloat>}
      {!inCells && !full && <div
        className={sharedStrip ? 'flex min-w-0 shrink-0 bg-tab-strip' : 'relative flex min-w-0 shrink-0'}
        data-chat-workspace-header={mode} data-kbd-scope="" data-chat-tool-shared={toolsShown && sharedStrip ? '' : undefined}
      >
        <SurfaceBox host={heads.chat} park={park} className="contents" />
        <SurfaceBox host={heads.tools} park={park} className="contents" />
      </div>}
      {chatTitle ? createPortal(chatTitle, heads.chat) : null}
      {toolTabs ? createPortal(toolTabs, heads.tools) : null}
    </>
  );
});

/**
 * @@@full-view-float — the tools' full view: the page fills the card and the host's own controls float over its edges, the
 * way out (and the block's buttons) in a pill at the top right, the conversation's composer (the same one, moved into
 * the box this gives the conversation's pane: FullViewComposerContext) along the bottom. What they cover is written on the workspace as `--page-cover-*`, which an App's
 * page there is told (`layout.cover`, @@@page-cover), so it keeps its own controls and its last lines clear of them.
 */
function FullViewFloat({ anchor, park, composerBox, children }: {
  anchor: string; park: RefObject<Element | null>; composerBox: (box: HTMLElement | null) => void; children: ReactNode;
}) {
  const corner = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const workspace = park.current?.closest<HTMLElement>('[data-chat-tool-workspace]');
    if (!workspace || typeof ResizeObserver === 'undefined') return undefined;
    const write = () => {
      const box = corner.current?.getBoundingClientRect();
      workspace.style.setProperty('--page-cover-top', `${Math.ceil(box?.height ?? 0)}px`);
      workspace.style.setProperty('--page-cover-right', `${Math.ceil(box?.width ?? 0)}px`);
      workspace.style.setProperty('--page-cover-bottom', `${Math.ceil(bottom.current?.getBoundingClientRect().height ?? 0)}px`);
    };
    write();
    const observer = new ResizeObserver(write);
    for (const element of [corner.current, bottom.current]) if (element) observer.observe(element);
    return () => {
      observer.disconnect();
      for (const edge of ['top', 'right', 'bottom']) workspace.style.removeProperty(`--page-cover-${edge}`);
    };
  }, [park]);
  useLayoutEffect(() => {
    composerBox(bottom.current);
    return () => composerBox(null);
  }, [composerBox]);
  return <>
    <div
      ref={corner}
      className="flex p-3"
      style={{ position: 'fixed', positionAnchor: anchor, top: 'anchor(top)', right: 'anchor(right)', zIndex: 'var(--z-pane-resident-chrome)' } as CSSProperties}
      data-chat-full-view-corner=""
    >
      <div className="flex h-[34px] items-center gap-1 rounded-full border border-border bg-background px-1 [--tabbar-actions-edge-gap:0px] [&>*:empty]:hidden" style={{ boxShadow: 'var(--shadow-lift)' }}>
        {children}
      </div>
    </div>
    <div
      ref={bottom}
      className="pointer-events-none"
      style={{ position: 'fixed', positionAnchor: anchor, left: 'anchor(left)', right: 'anchor(right)', bottom: 'anchor(bottom)', zIndex: 'var(--z-pane-resident-chrome)' } as CSSProperties}
      data-chat-composer-float=""
      // 「聚焦输入框」 finds the composer here while it floats (it precedes the hidden conversation's column in the document).
      data-region="composer"
    />
  </>;
}

/**
 * The capsule is centred on the whole card, so it could run under the block's buttons on its right in a narrow card (they
 * float on the capsule row, or sit at the end of the card's head beside the tools). Their width is written on the header
 * (--capsule-actions-lane); the capsule's layer keeps that much clear on its right (index.css .conversation-capsule-layer):
 * centred while there is room, never under a button.
 */
function measureCapsuleActions(row: HTMLDivElement | null): (() => void) | undefined {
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
