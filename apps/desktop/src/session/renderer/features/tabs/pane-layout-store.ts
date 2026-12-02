import { action, computed, makeObservable, observable, reaction } from 'mobx';
import { MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX, PaneStore } from '@renderer/features/tabs/pane-store';
import type { ChatToolLayoutMode, DisplacedTab, TabGroupsSnapshot, TabManagerSnapshot } from '@shared/view-state';
import type { TabEntry, TabViewContext } from './core/tab-provider';
import type {
  AnyTabProvider,
  KindOf,
  OpenArgsOf,
  TabOpenOptions,
  TabRegistry,
} from './core/tab-provider-registry';
import type { TabPersistenceAdapter } from './persistence';
import { accountTabPlacementMemory, type TabPlacementMemory } from './tab-placement-memory';
import { declaredShare } from './side-width';
import { CHAT_TOOL_DROP_PREFIX, CHAT_TOOL_MIN_VISIBLE_PANE_PX, chatToolDropId, type ChatToolSide } from './chat-tool-geometry';
import {
  equalizeSplit,
  evenSizes,
  insertBeside,
  layoutFor,
  minExtent,
  neighbourInOrder,
  paneLeaf,
  paneOrder,
  removePane,
  setSplitSizes,
  snapshotOf,
  type PaneEdge,
  type PaneLayoutNode,
} from './pane-layout-tree';

// 一格最窄多宽、最矮多高:定义挪到 pane-store(并排的两页也守它),这里照旧导出。
export { MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX };

/** 为什么分不出来:没有别的页可以并排 / 放不下两页。 */
export type SplitBlock = 'only-tab' | 'too-small';
/** 并排里另一页摆在哪一边(只有左右:「向下分」owner 11-05 拿掉了)。 */
export type PairEdge = 'left' | 'right';

export interface PaneLayoutStoreOptions {
  onActiveTabChange?: (tabId: string | undefined) => void;
  placementMemory?: TabPlacementMemory;
  /** Match only the owning conversation, even if other conversations are open as tabs. */
  isPrimaryChatTab?: (entry: TabEntry) => boolean;
}

type PopulatedChatToolLayout = Exclude<ChatToolLayoutMode, 'empty'>;

export interface Pane<R extends TabRegistry = TabRegistry> {
  paneId: string;
  pane: PaneStore<R>;
}

/** 一枚页签单独成窗时装它的那一格:不在布局里(这条会话的格子照旧),记着它是从哪一格拿出来的。 */
export interface WindowPane<R extends TabRegistry = TabRegistry> extends Pane<R> {
  originPaneId: string;
}

/** A drop on a pane's edge (#7052): `pane-edge-<edge>-<paneId>` — the tab goes into a new pane on that side. */
export const PANE_EDGE_DROP_PREFIX = 'pane-edge-';
export const paneEdgeDropId = (edge: PaneEdge, paneId: string) => `${PANE_EDGE_DROP_PREFIX}${edge}-${paneId}`;
const parseEdgeDrop = (overId: string): { edge: PaneEdge; paneId: string } | null => {
  const match = /^pane-edge-(left|right|top|bottom)-(.+)$/.exec(overId);
  return match ? { edge: match[1] as PaneEdge, paneId: match[2] } : null;
};

/**
 * One session's tabs (spec session-page「并排」): **one tab strip**, at most one pair.
 *
 * @@@pair - while two pages stand side by side, the second pane holds the side: its page in front, plus the pages it
 * showed before (kept mounted there, as any hidden tab). The strip is drawn once for both - the main pane's strip with
 * the side joined right after the pinned tab and the side pane's other pages after it - so a session never shows a
 * second strip. Every entry that shows two pages — opening from a conversation, the tab
 * menu's 「向右分」, dragging to an edge, ⌘\ — goes through `pairWith`; 「拆开」 and closing either one go through
 * `unpair`. Moving a tab between the two panes is detach + adopt: the resource survives, no lifecycle calls.
 */
export class PaneLayoutStore<R extends TabRegistry = TabRegistry> {
  readonly groups: Pane<R>[] = [];
  /**
   * 单独成窗的页签各自那一格(spec session-page「一屏几块」:拖到窗口外 = 单独成窗,一枚页签也行),按格子 id。
   * 不在 `groups` / `layout` 里:这条会话在屏上的格子不因它变形;页签的资源(终端进程等)原样跟过去。
   * 存档时它们记回原来那一格 —— 窗随主窗重载而关,读回来它就在原处。
   */
  // 记成不带类型参数的那种:带上它,这个存储对类型参数就成了不变的(会话页按宽的那种传它)。
  private readonly _windowPanes = observable.map<string, WindowPane>({}, { deep: false });

  get windowPanes(): ReadonlyMap<string, WindowPane> {
    return this._windowPanes;
  }
  activePaneId: string;
  private _singlePaneHost = false;
  /** The displayed side pane; a recorded background pair need not occupy it yet. */
  sidePaneId: string | null = null;
  private _pair: { pinnedTabId: string; sideTabId: string } | null = null;
  /**
   * The user separated a pair (拆开, ⌘\): from now on what a conversation opens is an ordinary tab, until the user
   * splits again (spec session-page「拆开 = 不分屏」). With the per-page memory it is an OR: either says separate.
   */
  pairDeclined = false;
  /**
   * @@@displaced - what each tab pushed out of the pair (owner 11-05 msg:00b090e9): closing it brings that one back,
   * beside what remains. One level per tab; closing a pushed-out tab hands its own record to whoever pointed at it, so
   * a chain unwinds one step per close. The user rearranging the pair (拆开, 向右分, a drag) clears its records.
   */
  private readonly _displaced = observable.map<string, DisplacedTab>({}, { deep: false });
  /**
   * @@@side-width - the pair's cut belongs to the page on the side, not to the cut: each page that has been dragged
   * there keeps its own share, by tab id, for as long as the tab lives (and across restarts). A page never dragged
   * comes at its declared width (`side-width.ts`) or as a peer, half each. Whichever page arrives on the side — opened,
   * pushing another out, coming back when what pushed it out closes, its tab clicked — brings its own width.
   */
  private readonly _sideShares = observable.map<string, number>({}, { deep: false });

  /** Hosts that draw one pane, such as the phone, declare that independently of their size. */
  setSinglePaneHost(singlePane: boolean): void { this._singlePaneHost = singlePane; }

  get narrow(): boolean {
    return this._singlePaneHost || !!this.dimensions && this.dimensions.width < minExtent(this.layout, 'width', this.paneMinWidth);
  }

  /** The narrowest this pane is drawn: what the page in front of it asks for (`minWidth`), else MIN_PANE_WIDTH_PX. */
  paneMinWidth = (paneId: string, tabId?: string): number => {
    const pane = this.groups.find((group) => group.paneId === paneId)?.pane;
    const active = tabId ?? pane?.resolvedActiveTabId;
    const entry = active ? pane?.entries.get(active) : undefined;
    const required = (entry && this._registry.has(entry.kind) ? this._registry.get(entry.kind).minWidth : undefined) ?? MIN_PANE_WIDTH_PX;
    return this.chatWorkspaceMode ? Math.max(required, CHAT_TOOL_MIN_VISIBLE_PANE_PX) : required;
  };
  /** How the panes are cut. Replaced whole on every change (pane-layout-tree.ts is pure). */
  layout: PaneLayoutNode;

  /**
   * True when the owning task view is the currently active route.
   * Stored as an observable.box so it is reactive before makeObservable runs,
   * allowing the per-pane onActivate reactions (fireImmediately) to track it
   * correctly during pane construction.
   */
  private readonly _isViewActiveBox = observable.box(false);

  /** Expose as a plain getter for external consumers (e.g. tests, VM). */
  get isViewActive(): boolean {
    return this._isViewActiveBox.get();
  }

  private readonly _registry: R;
  private readonly _ctx: TabViewContext;
  private readonly _persistor: TabPersistenceAdapter | undefined;
  private _persistDisposer: (() => void) | null = null;
  private readonly _autoCloseDisposers = new Map<string, () => void>();
  private readonly _onActiveTabChange: ((tabId: string | undefined) => void) | undefined;
  private readonly _placementMemory: TabPlacementMemory;
  private readonly _activeTabDisposer: () => void;
  private readonly _isPrimaryChatTab: PaneLayoutStoreOptions['isPrimaryChatTab'];
  private readonly _chatToolLayout = observable.box<PopulatedChatToolLayout | undefined>(undefined);
  private readonly _chatToolDisposer?: () => void;
  private readonly _chatWorkspaceHosts = observable.box(0);
  /**
   * @@@leaving-panes — panes the chat workspace stopped showing that are still on screen: the view moves their cell to
   * nothing and says when it is there (`panesLanded`). Until then they are shown — live, ❌ a picture of them.
   */
  private readonly _leavingPaneIds = observable.set<string>();
  /**
   * @@@closing-pane — a pane whose last tab was closed while a view moves the root cut: it stays, inert and out of the
   * strip, while its cell goes to nothing, and `close` (the tab's real removal, and with it the pane's) runs when the view
   * lands (`panesLanded`) or anything else changes the panes first. Its page is live to the end, ❌ a picture of it.
   */
  private readonly _closing = observable.box<{ paneId: string; close: () => void } | null>(null, { deep: false });
  /** Views that move the root cut on a track (PaneTreeView, wide): only they say when a pane is off the screen. */
  private readonly _motionHosts = observable.box(0);
  private _lastPersistentActivePaneId: string;
  private readonly _lastPersistentActiveTabIds = new Map<string, string | undefined>();

  constructor(
    registry: R,
    ctx: TabViewContext,
    persistor?: TabPersistenceAdapter,
    opts?: PaneLayoutStoreOptions
  ) {
    this._registry = registry;
    this._ctx = ctx;
    this._persistor = persistor;
    this._onActiveTabChange = opts?.onActiveTabChange;
    this._isPrimaryChatTab = opts?.isPrimaryChatTab;
    this._placementMemory = opts?.placementMemory ?? accountTabPlacementMemory();

    const initial = this._createPane();
    this.groups.push(initial);
    this.activePaneId = initial.paneId;
    this._lastPersistentActivePaneId = initial.paneId;
    this.layout = paneLeaf(initial.paneId);

    makeObservable<this, '_pair' | '_singlePaneHost'>(this, {
      groups: observable,
      activePaneId: observable,
      _singlePaneHost: observable,
      narrow: computed,
      sidePaneId: observable,
      _pair: observable.ref,
      pairDeclined: observable,
      setSinglePaneHost: action,
      dimensions: observable.ref,
      setDimensions: action,
      layout: observable.ref,
      paneSizes: computed,
      isViewActive: computed,
      focusedPane: computed,
      mainGroup: computed,
      sideGroup: computed,
      pair: computed,
      isPairVisible: computed,
      stripTabIds: computed,
      primaryChatTabId: computed,
      chatToolLayout: computed,
      setChatToolLayout: action,
      chatWorkspaceMode: computed,
      chatWorkspacePanes: computed,
      chatWorkspaceSinglePaneId: computed,
      panesLanded: action,
      closingPaneId: computed,
      attachMotion: action,
      showChatWorkspaceConversation: action,
      attachChatWorkspace: action,
      moveChatToolGroup: action,
      collapseChatToolSide: action,
      toggleChatToolSplit: action,
      splitRight: action,
      splitPane: action,
      pairWith: action,
      unpair: action,
      closePane: action,
      handleDragEnd: action,
      setActiveGroup: action,
      setViewActive: action,
      setSplitSizes: action,
      equalizeSplit: action,
      restoreSnapshot: action,
      open: action,
      detachToWindow: action,
      returnFromWindow: action,
      // 会话页挂上来的时候页签右键可能已经画好了(刷新后页签先于会话页的挂接出现):挂上 = 菜单跟着重算。
      windowOpener: observable.ref,
      setWindowOpener: action,
    });

    if (this._isPrimaryChatTab) {
      this._chatToolDisposer = reaction(() => this._hasToolTabs(), (hasTools) => {
        if (!hasTools) this._chatToolLayout.set(undefined);
      });
    }

    // Runtime-only tabs may take live focus, but must not replace persisted navigation state.
    this._activeTabDisposer = reaction(
      () => {
        const pane = this.focusedPane;
        const tabId = pane.resolvedActiveTabId;
        return {
          paneId: this.activePaneId,
          tabId,
          isPersistent: this._isPersistentTab(pane, tabId),
        };
      },
      ({ paneId, tabId, isPersistent }) => {
        if (!isPersistent) return;
        this._lastPersistentActivePaneId = paneId;
        this._lastPersistentActiveTabIds.set(paneId, tabId);
        this._onActiveTabChange?.(tabId);
      },
      { fireImmediately: true }
    );
  }

  get primaryChatTabId(): string | undefined {
    const matches = this._isPrimaryChatTab;
    if (!matches) return undefined;
    for (const { pane } of this.groups) {
      for (const entry of pane.entries.values()) {
        if (matches(entry)) return entry.tabId;
      }
    }
    return undefined;
  }

  private _hasToolTabs(): boolean {
    const matches = this._isPrimaryChatTab;
    return !!matches && this.groups.some(({ pane }) => [...pane.entries.values()].some((entry) => !matches(entry)));
  }

  /** The user can change visibility without changing pane ownership, geometry or the two-tool pair. */
  get chatToolLayout(): ChatToolLayoutMode | undefined {
    if (!this.primaryChatTabId) return undefined;
    return this._hasToolTabs() ? this._chatToolLayout.get() ?? 'split' : 'empty';
  }

  setChatToolLayout(mode: PopulatedChatToolLayout): void {
    if (!this.primaryChatTabId || !this._hasToolTabs()) return;
    this._chatToolLayout.set(mode);
    if (mode === 'full') {
      const tools = this.chatWorkspacePanes?.tools;
      if (tools) this.activePaneId = tools.paneId;
    }
    this._focusChatWorkspacePage();
  }

  /** Only a mounted desktop chat uses the new chrome. A displayed pair of two tools keeps its own layout. */
  get chatWorkspaceMode(): ChatToolLayoutMode | undefined {
    if (!this._chatWorkspaceHosts.get() || this._singlePaneHost) return undefined;
    const primary = this.primaryChatTabId;
    const pair = this._shownPair;
    if (!primary || (pair && pair.pinned !== primary && pair.side !== primary)) return undefined;
    return this.chatToolLayout;
  }

  get chatWorkspacePanes(): { chat: Pane<R>; tools?: Pane<R> } | undefined {
    const id = this.chatWorkspaceMode && this.primaryChatTabId;
    const chat = id ? this._groupOf(id) : undefined;
    if (!chat) return undefined;
    return { chat, tools: this.groups.find((group) => group !== chat) };
  }

  get chatToolSide(): ChatToolSide | undefined {
    const tools = this.chatWorkspacePanes?.tools;
    return tools && (this.groups[0] === tools ? 'left' : 'right');
  }

  canDropChatToolGroup(tabId: string): boolean {
    const panes = this.chatWorkspacePanes;
    if (!panes?.tools?.pane.entries.has(tabId) || this.chatWorkspaceMode === 'hidden') return false;
    const width = this.dimensions?.width;
    return width === undefined || width >= this.paneMinWidth(panes.chat.paneId) + this.paneMinWidth(panes.tools.paneId, tabId) + 1;
  }

  moveChatToolGroup(tabId: string, side: ChatToolSide): void {
    if (!this.canDropChatToolGroup(tabId)) return;
    const node = this.layout;
    const panes = this.chatWorkspacePanes!;
    if (node.type !== 'split' || node.children.length !== 2 || !panes.tools) return;
    if (this.chatToolSide !== side) {
      this.layout = { ...node, orientation: 'horizontal', children: [...node.children].reverse() };
      this._syncGroupOrder();
    }
    this.setChatToolLayout('split');
    panes.tools.pane.setActiveTab(tabId);
    this._seatShown();
  }

  collapseChatToolSide(side: ChatToolSide): void {
    if (this.chatWorkspaceMode === 'split') {
      this.setChatToolLayout(side === this.chatToolSide ? 'hidden' : 'full');
    }
  }

  toggleChatToolSplit(): boolean {
    const mode = this.chatWorkspaceMode;
    if (mode === 'full' || mode === 'hidden') this.setChatToolLayout('split');
    else if (mode === 'split') this.unpair({ declined: true });
    else return false;
    return true;
  }

  /** Side by side with the tools on the right, the conversation and the tools are two cards (index.css `[data-chat-tool-card]`). */
  get chatToolCardPaneId(): string | undefined {
    const mode = this.chatWorkspaceMode;
    const tools = this.chatWorkspacePanes?.tools;
    if (!tools || this.narrow || this.groups[0] === tools) return undefined;
    // Hidden but still on the track, the tools are on their way off (@@@leaving-panes): the two cards stay until they are.
    return mode === 'split' || (mode === 'hidden' && this.isPaneShown(tools.paneId)) ? tools.paneId : undefined;
  }

  get chatWorkspaceSinglePaneId(): string | undefined {
    const panes = this.chatWorkspacePanes;
    if (this.chatWorkspaceMode === 'hidden') return panes?.chat.paneId;
    if (this.chatWorkspaceMode === 'full') return this.activePaneId === panes?.chat.paneId ? panes.chat.paneId : panes?.tools?.paneId;
    return undefined;
  }

  showChatWorkspaceConversation(): void {
    const panes = this.chatWorkspacePanes;
    if (!panes) return;
    this.activePaneId = panes.chat.paneId;
  }

  isPaneShown(paneId: string): boolean {
    const single = this.chatWorkspaceSinglePaneId;
    return single ? single === paneId || this._leavingPaneIds.has(paneId) : !this.narrow || this.activePaneId === paneId;
  }

  /** The view's cells came to rest: panes leaving the screen are off it. */
  panesLanded(): void {
    this._leavingPaneIds.clear();
    this._finishClosing();
  }

  /** The pane going off the screen after its last tab closed (@@@closing-pane). */
  get closingPaneId(): string | undefined {
    return this._closing.get()?.paneId;
  }

  attachMotion(): () => void {
    this._motionHosts.set(this._motionHosts.get() + 1);
    return action(() => {
      this._motionHosts.set(this._motionHosts.get() - 1);
      this._finishClosing();
    });
  }

  private _finishClosing(): void {
    const closing = this._closing.get();
    this._closing.set(null);
    closing?.close();
  }

  /** Closing `tabId` closes its pane: a child of the root cut a view moves goes off it first. */
  private _closesPane(paneId: string, tabId: string, close: () => void): boolean {
    this._finishClosing();
    const group = this.groups.find((candidate) => candidate.paneId === paneId);
    const root = this.layout;
    const onRoot = root.type === 'split' && root.children.some((child) => child.type === 'pane' && child.paneId === paneId);
    if (!group || !onRoot || !this._motionHosts.get() || this.narrow || this.chatWorkspaceSinglePaneId) return false;
    if (this.groups.length <= 1 || group.pane.tabOrder.length !== 1 || group.pane.tabOrder[0] !== tabId) return false;
    this._closing.set({ paneId, close });
    if (this.activePaneId === paneId) {
      const next = neighbourInOrder(this.layout, paneId, 'after') ?? neighbourInOrder(this.layout, paneId, 'before');
      if (next) this.activePaneId = next;
    }
    return true;
  }

  attachChatWorkspace(): () => void {
    this._chatWorkspaceHosts.set(this._chatWorkspaceHosts.get() + 1);
    // Old snapshots and tool-to-tool pairs may still have tools in the chat pane.
    const stop = reaction(
      () => {
        const panes = this.chatWorkspacePanes;
        if (!panes || this.chatWorkspaceMode === 'empty') return undefined;
        if (panes.tools && panes.chat.pane.tabOrder.length === 1) return undefined;
        const candidates = [this.focusedPane.resolvedActiveTabId, ...this.stripTabIds];
        return candidates.find((id) => id && id !== this.primaryChatTabId);
      },
      (tabId) => { if (tabId) this._selectChatWorkspaceTab(tabId, false); },
      { fireImmediately: true }
    );
    // Hiding the other page (hidden, full) takes it off the screen; switching the one page on screen (full) is a page swap.
    const stopLeaving = reaction(
      () => this.chatWorkspaceSinglePaneId,
      (single, was) => {
        this._leavingPaneIds.clear();
        if (single && !was && !this.narrow) for (const { paneId } of this.groups) if (paneId !== single) this._leavingPaneIds.add(paneId);
      }
    );
    this._focusChatWorkspacePage();
    return action(() => {
      stop();
      stopLeaving();
      this._leavingPaneIds.clear();
      this._chatWorkspaceHosts.set(this._chatWorkspaceHosts.get() - 1);
    });
  }

  private _focusChatWorkspacePage(): void {
    const single = this.chatWorkspaceSinglePaneId;
    if (single) this.activePaneId = single;
  }

  /** Keep all tools in one pane so changing the selected tool preserves order and the chat resource; each tool brings its own width. */
  private _selectChatWorkspaceTab(tabId: string, focus = true): boolean {
    const primary = this.primaryChatTabId;
    const panes = this.chatWorkspacePanes;
    if (!primary || !panes) return false;
    if (tabId === primary) {
      this.activePaneId = panes.chat.paneId;
      panes.chat.pane.activeTabId = primary;
      return true;
    }

    const order = panes.chat.pane.tabOrder.length > 1 ? this.stripTabIds : [];
    if (!panes.tools) this.pairWith(primary, tabId, { by: 'restore' });
    const chat = this._groupOf(primary)!;
    const tools = this.groups.find((group) => group !== chat);
    if (!tools) return false;
    for (const id of order) {
      if (id !== primary) this._move(id, tools);
    }
    // Moving an existing tool leaves its resource intact. Reorder only if a legacy chat pane supplied pages.
    const wanted = order.filter((id) => id !== primary && tools.pane.entries.has(id));
    wanted.forEach((id, to) => {
      const from = tools.pane.tabOrder.indexOf(id);
      if (from !== to) tools.pane.reorderTabs(from, to);
    });
    chat.pane.activeTabId = primary;
    const arriving = tools.pane.resolvedActiveTabId !== tabId;
    tools.pane.activeTabId = tabId;
    this._recordChatWorkspacePair();
    // A tool brought to the front is a page arriving on the side: it comes at its own width (@@@side-width), ❌ the
    // width the tool before it left on the pane.
    if (arriving) this._seatSide(primary, tabId);
    // Explicit selection reveals its destination; passive restoration keeps the chosen visibility.
    if (focus && this.chatWorkspaceMode === 'hidden') this.setChatToolLayout('split');
    if (focus && this.chatWorkspaceMode !== 'hidden') this.activePaneId = tools.paneId;
    this._focusChatWorkspacePage();
    return true;
  }

  private _recordChatWorkspacePair(): void {
    const pair = this._shownPair;
    this._pair = pair ? { pinnedTabId: pair.pinned, sideTabId: pair.side } : null;
  }

  private _restoreChatToolLayout(saved: TabGroupsSnapshot['chatToolLayout']): void {
    const primary = this.primaryChatTabId;
    if (!primary || !this._hasToolTabs()) {
      this._chatToolLayout.set(undefined);
    } else if (saved === 'split' || saved === 'full' || saved === 'hidden') {
      this._chatToolLayout.set(saved);
    } else if (this.sidePaneId !== null) {
      this._chatToolLayout.set('split');
    } else {
      this._chatToolLayout.set(this.focusedPane.resolvedActiveTabId === primary ? 'hidden' : 'full');
    }
  }

  setViewActive(active: boolean): void {
    this._isViewActiveBox.set(active);
  }

  get focusedPane(): PaneStore<R> {
    return this.groups.find((g) => g.paneId === this.activePaneId)?.pane ?? this.groups[0].pane;
  }

  /** The pane holding every tab but the side. */
  get mainGroup(): Pane<R> {
    return this.groups.find((g) => g.paneId !== this.sidePaneId) ?? this.groups[0];
  }

  get sideGroup(): Pane<R> | undefined {
    return this.sidePaneId === null ? undefined : this.groups.find((g) => g.paneId === this.sidePaneId);
  }

  /** The one recorded pair, including when the person is viewing different content. */
  get pair(): { pinned: string; side: string } | null {
    return this._pair ? { pinned: this._pair.pinnedTabId, side: this._pair.sideTabId } : null;
  }

  get isPairVisible(): boolean {
    const pair = this.pair;
    const shown = this._shownPair;
    return !!pair && shown?.pinned === pair.pinned && shown.side === pair.side;
  }

  /** The two pages on screen side by side, whichever pair is recorded. */
  private get _shownPair(): { pinned: string; side: string } | null {
    const side = this.sideGroup?.pane.resolvedActiveTabId;
    const pinned = this.mainGroup.pane.resolvedActiveTabId;
    return side && pinned ? { pinned, side } : null;
  }

  /** The one strip, left to right: the main pane's tabs, the side pane's right after the pinned one (side in front first). */
  get stripTabIds(): string[] {
    const main = this.mainGroup.pane;
    const closing = this.closingPaneId;
    const side = this.sideGroup && this.sideGroup.paneId !== closing ? this.sideGroup.pane : undefined;
    const sideTabs = side ? [side.resolvedActiveTabId!, ...side.tabOrder.filter((id) => id !== side.resolvedActiveTabId)] : [];
    const order = main.tabOrder.flatMap((id) => id === main.resolvedActiveTabId ? [id, ...sideTabs] : [id]);
    const pair = this.pair;
    if (!pair || closing === this.sideGroup?.paneId) return order;
    return order.filter((id) => id !== pair.side).flatMap((id) => id === pair.pinned ? [id, pair.side] : [id]);
  }

  /** ⌘\: paired = 拆开; else the tab in front goes side by side with the one looked at before it. */
  splitRight(): void {
    if (this.toggleChatToolSplit()) return;
    if (this.pair || this.sidePaneId !== null) this.unpair({ declined: true });
    else this.splitPane(this.activePaneId, 'right');
  }

  /**
   * 哪一枚能单独成窗、怎么开:会话页那一侧知道(会话自己那枚 = 整个会话,App 那枚 = 这个 App),由它挂上来;
   * 没挂(测试、新建任务页)= 哪一枚都不能。
   */
  windowOpener: ((tabId: string) => (() => void) | null) | null = null;

  setWindowOpener(opener: ((tabId: string) => (() => void) | null) | null): void {
    this.windowOpener = opener;
  }

  /** 要打开的那枚(只开一份的那种)正在某扇窗里:把那扇窗提到前面。会话页那一侧挂上来。 */
  windowRevealer: ((windowPaneId: string) => void) | null = null;

  setWindowRevealer(revealer: ((windowPaneId: string) => void) | null): void {
    this.windowRevealer = revealer;
  }

  /**
   * 把 `tabId` 从它那一格拿出来,放进一格只属于一扇窗的格子(资源不重建)。返回那一格的 id;找不到这枚 = null。
   * 原来那一格因此空了就照常收掉(关窗时回到焦点那一格)。
   */
  detachToWindow(tabId: string): string | null {
    const source = this.groups.find((g) => g.pane.entries.has(tabId));
    if (!source) return null;
    this._rememberPlacement(source.pane.entries.get(tabId)!, 'separate');
    const pair = this.pair;
    const wasActive = source.pane.resolvedActiveTabId === tabId;
    const at = source.pane.tabOrder.indexOf(tabId);
    const after = at > 0 ? source.pane.tabOrder[at - 1] : null;
    const detached = source.pane.detachTab(tabId);
    if (!detached) return null;
    if (pair && (tabId === pair.pinned || tabId === pair.side)) this._pair = null;
    // Windowing a hidden member only clears its recorded pair; the content being used stays put.
    if (this.chatWorkspacePanes?.tools === source) this._recordChatWorkspacePair();
    else if (wasActive && this.sidePaneId !== null) this._collapseDisplay(source.paneId === this.sidePaneId ? 'pinned' : 'side', after);
    const paneId = crypto.randomUUID();
    const pane = new PaneStore<R>(this._registry, this._ctx, {
      layoutOpener: (kind, args, config) => this.open(kind, args, config),
      // 窗开着就是看得见的,和这条会话此刻是不是正看着的那页无关。
      isViewActive: () => true,
    });
    pane.adoptEntry(detached.entry, detached.resource, { activate: true, shown: detached.shown });
    this._windowPanes.set(paneId, { paneId, pane, originPaneId: source.paneId });
    // 窗里那枚被 × 关掉了:这一格跟着收掉(窗也就跟着关)。
    this._autoCloseDisposers.set(
      paneId,
      reaction(
        () => pane.tabOrder.length,
        (length) => {
          if (length === 0) this._dropWindowPane(paneId);
        }
      )
    );
    return paneId;
  }

  /** 窗里的页签回到主格的页签条(那扇窗关了):只是回去,不抢焦点。 */
  returnFromWindow(windowPaneId: string): void {
    const windowPane = this.windowPanes.get(windowPaneId);
    if (!windowPane) return;
    const workspace = this.chatWorkspacePanes;
    const target = workspace?.tools ?? this.mainGroup;
    const returned = [...windowPane.pane.tabOrder];
    for (const tabId of returned) {
      const detached = windowPane.pane.detachTab(tabId);
      if (detached) target.pane.adoptEntry(detached.entry, detached.resource, { activate: false, shown: detached.shown });
    }
    if (workspace && returned.length && !workspace.tools) this._selectChatWorkspaceTab(returned[returned.length - 1], false);
    this._dropWindowPane(windowPaneId);
  }

  private _dropWindowPane(windowPaneId: string): void {
    const windowPane = this.windowPanes.get(windowPaneId);
    if (!windowPane) return;
    this._autoCloseDisposers.get(windowPaneId)?.();
    this._autoCloseDisposers.delete(windowPaneId);
    this._windowPanes.delete(windowPaneId);
    windowPane.pane.dispose();
  }

  /** Why `splitPane` would not pair `tabId` (default: the tab in front) with another page (null = it would). */
  splitBlocked(paneId: string, tabId?: string, edge?: PaneEdge): SplitBlock | null {
    if (edge === 'top' || edge === 'bottom') return 'too-small';
    const moving = tabId ?? this.focusedPane.resolvedActiveTabId;
    if (!this.groups.some((group) => group.paneId === paneId) || !moving || !this.stripTabIds.some((id) => id !== moving)) return 'only-tab';
    return this.roomToSplit() ? null : 'too-small';
  }

  allowsTabEdgeDrop(paneId: string, tabId: string, edge: PaneEdge): boolean {
    const tools = this.chatWorkspacePanes?.tools;
    if (tools?.pane.entries.has(tabId) && (this.chatWorkspaceMode !== 'split' || paneId !== tools.paneId || tools.pane.tabOrder.length < 2)) return false;
    return this.splitBlocked(paneId, tabId, edge) === null;
  }

  /** Room for two pages side by side, each at least MIN_PANE_WIDTH_PX (can't measure = room: tests, not drawn yet). */
  private roomToSplit(): boolean {
    const width = this.dimensions?.width;
    if (!width) return typeof window === 'undefined' || window.innerWidth >= MIN_PANE_WIDTH_PX * 2 + 1;
    return width >= MIN_PANE_WIDTH_PX * 2 + 1;
  }

  /**
   * The tree as drawn (PaneTreeView measures it): the room its panes share. A pane's own page is no measure of its
   * cell — in full screen it covers the workspace.
   */
  dimensions: { width: number; height: number } | null = null;

  setDimensions(width: number, height: number): void {
    const first = !this.dimensions;
    this.dimensions = { width, height };
    // A layout restored before it was measured keeps its saved cut only until now: the first measurement seats the side
    // page like any other way it comes there (@@@seat-side) — a dragged width wins, else the page's own, else half.
    if (first) this._seatShown();
  }

  /**
   * The user splits (tab menu 「向右分」, a drag to an edge, ⌘\): `tabId` (default: the tab in front) goes side by side
   * with the target pane's page, on `edge` (its previous page when splitting its own active tab).
   * Splitting is the user choosing to split again (clears 拆开).
   */
  splitPane(paneId: string, edge: PaneEdge, tabId?: string): boolean {
    this._finishClosing();
    if (this.splitBlocked(paneId, tabId, edge) !== null) return false;
    const moving = tabId ?? this.focusedPane.resolvedActiveTabId!;
    const pane = this.groups.find((group) => group.paneId === paneId)!.pane;
    const sibling = this.groups.find((group) => group.pane !== pane)?.pane.resolvedActiveTabId;
    // Splitting from the shared tool strip can still pair two tools.
    const localTools = this.chatWorkspacePanes?.tools?.pane === pane ? pane.tabOrder : [];
    const beside = [pane.resolvedActiveTabId, pane.previousActiveTabId, ...localTools, sibling, ...pane.tabOrder]
      .find((id) => id && id !== moving);
    if (!beside) return false;
    this.pairDeclined = false;
    this.pairWith(beside, moving, { edge: edge as PairEdge, focus: true, by: 'user' });
    return true;
  }

  /**
   * Keep `current` in its pane and show `other` beside it. Snapshot roles `pinned` and `side` still describe the main
   * and side panes, whichever page is being preserved. Replaced pages remain ordinary tabs in the strip.
   * `activate: false` only records the pair; focus stays unless explicitly requested. The pair
   * already recorded and already on screen (only the focus moves: a tab already in front clicked, the full-screen
   * button): its shares stay — no page arrived. A pair recorded in the background and lit up now, or a page brought back
   * when another closed, is a page arriving: it comes at its own width.
   */
  pairWith(current: string, other: string, opts: { edge?: PairEdge; focus?: boolean; activate?: boolean; by?: 'push' | 'user' | 'restore' } = {}): void {
    const currentGroup = this._groupOf(current);
    if (current === other || !currentGroup || !this._groupOf(other)) return;
    const [pinned, side] = currentGroup === this.sideGroup ? [other, current] : [current, other];
    const before = this.pair;
    const extent = this._pairExtent();
    const main = this.mainGroup;
    const activate = opts.activate ?? true;
    const shown = this._shownPair;
    const displaced = activate ? shown : before;
    const unchanged = before?.pinned === pinned && before.side === side && shown?.pinned === pinned && shown.side === side;
    this._pair = { pinnedTabId: pinned, sideTabId: side };
    if (activate) this._showPair(currentGroup, main, pinned, side, other, extent, unchanged, opts);
    this._rememberPairPlacement(pinned, side);
    this._recordDisplaced(opts.by, pinned, side, before, displaced);
  }

  /** pairWith's on-screen part: both pages in their panes, in front, seated; the focus moved when asked. */
  private _showPair(
    currentGroup: Pane<R>,
    main: Pane<R>,
    pinned: string,
    side: string,
    other: string,
    extent: number | null,
    unchanged: boolean,
    opts: { edge?: PairEdge; focus?: boolean },
  ): void {
    let sideGroup = this.sideGroup;
    if (this._groupOf(pinned) !== main) this._move(pinned, main);
    if (!sideGroup) {
      sideGroup = this._createPane();
      this.groups.push(sideGroup);
      this.sidePaneId = sideGroup.paneId;
    }
    if (this._groupOf(side) !== sideGroup) this._move(side, sideGroup);
    const rebuilt = !!opts.edge || this.layout.type === 'pane';
    if (rebuilt) {
      const target = currentGroup === main ? sideGroup : main;
      this.layout = insertBeside(paneLeaf(currentGroup.paneId), currentGroup.paneId, target.paneId, opts.edge ?? 'right');
      this._syncGroupOrder();
    }
    main.pane.activeTabId = pinned;
    sideGroup.pane.activeTabId = side;
    if (rebuilt || !unchanged) this._seatSide(pinned, side, extent);
    if (opts.focus) this.activePaneId = this._groupOf(other)!.paneId;
  }

  private _rememberPairPlacement(pinned: string, side: string): void {
    for (const id of [pinned, side]) {
      const entry = this._groupOf(id)?.pane.entries.get(id);
      if (entry) this._rememberPlacement(entry, 'beside');
    }
  }

  /** pairWith's record of what the pair pushed out (a push), or the user's own pair clearing those records. */
  private _recordDisplaced(
    byOption: 'push' | 'user' | 'restore' | undefined,
    pinned: string,
    side: string,
    before: { pinned: string; side: string } | null,
    displaced: { pinned: string; side: string } | null,
  ): void {
    const by = byOption ?? 'push';
    if (by === 'user') {
      for (const id of [pinned, side, before?.pinned, before?.side]) if (id) this._displaced.delete(id);
    } else if (by === 'push' && displaced) {
      const entering = [pinned, side].filter((id) => id !== displaced.pinned && id !== displaced.side);
      const leaving = (['pinned', 'side'] as const).filter((role) => displaced[role] !== pinned && displaced[role] !== side);
      if (entering.length === 1 && leaving.length === 1) this._displaced.set(entering[0], { tabId: displaced[leaving[0]], role: leaving[0] });
    }
  }

  /**
   * A tab turned into another kind of page where it stands (the 「+」 page into a folder, a link to a file, Back): a page
   * arriving there, so on screen in the pair it comes at its own width (@@@seat-side) — ❌ the width the page before it
   * had, dragged or declared (owner 11-22: a folder opened from the 「+」 page came at the 「+」 page's width). Another
   * page of the same kind (a chat's members, then its announcement) is still that page: a dragged width stays.
   */
  private _kindChanged(tabId: string): void {
    this._sideShares.delete(tabId);
    const pair = this._shownPair;
    if (pair && (tabId === pair.side || tabId === pair.pinned)) this._seatShown();
  }

  /** A tab left for good: hand its record on; if it was on screen in the pair, bring back what it pushed out. */
  private _tabRemoved(paneId: string, tabId: string, wasActive: boolean, after: string | null): void {
    const pair = this.pair;
    const member = pair && (tabId === pair.pinned || tabId === pair.side);
    const displayed = this._removedTabDisplayed(pair, paneId, tabId, wasActive);
    if (member) this._pair = null;
    this._sideShares.delete(tabId);
    const workspaceTools = this.chatWorkspacePanes?.tools;
    // The remaining tools already belong to their own pane. The pane is removed only when its last page closes.
    if (workspaceTools?.paneId === paneId) {
      this._workspaceToolRemoved(tabId, wasActive);
      return;
    }
    const record = this._handOnDisplaced(tabId);
    const remaining = member ? tabId === pair.pinned ? pair.side : pair.pinned : undefined;
    // Valid only while it is still an ordinary tab of this strip: not closed, not in a window, not on screen.
    const back = record && remaining && record.tabId !== remaining && this._groupOf(record.tabId) ? record : undefined;
    if (back && remaining) {
      this._bringBackDisplaced(back, remaining, displayed, paneId, wasActive, after);
      return;
    }
    if (wasActive && this.sidePaneId !== null) this._collapseDisplay(paneId === this.sidePaneId ? 'pinned' : 'side', after);
  }

  /** The removed tab was one of the pair, in front on its own side, while the pair was on screen. */
  private _removedTabDisplayed(pair: { pinned: string; side: string } | null, paneId: string, tabId: string, wasActive: boolean): boolean {
    return !!pair && wasActive && (paneId === this.sidePaneId
      ? tabId === pair.side && this.mainGroup.pane.resolvedActiveTabId === pair.pinned
      : tabId === pair.pinned && this.sideGroup?.pane.resolvedActiveTabId === pair.side);
  }

  private _workspaceToolRemoved(tabId: string, wasActive: boolean): void {
    this._displaced.delete(tabId);
    this._recordChatWorkspacePair();
    // The tool behind it comes to the front: a page arriving on the side.
    if (wasActive) this._seatShown();
  }

  /** Drop the removed tab's record; records that pointed at it take its own record over (or go). Returns its record. */
  private _handOnDisplaced(tabId: string): DisplacedTab | undefined {
    const record = this._displaced.get(tabId);
    this._displaced.delete(tabId);
    for (const [other, pointed] of [...this._displaced]) {
      if (pointed.tabId !== tabId) continue;
      if (record) this._displaced.set(other, record);
      else this._displaced.delete(other);
    }
    return record;
  }

  /** The page the removed one pushed out comes back beside the page that stayed. */
  private _bringBackDisplaced(back: DisplacedTab, remaining: string, displayed: boolean, paneId: string, wasActive: boolean, after: string | null): void {
    const opts = { by: 'restore' as const, activate: displayed };
    if (back.role === 'pinned') this.pairWith(back.tabId, remaining, opts);
    else this.pairWith(remaining, back.tabId, opts);
    // A one-pane host returns to the page that stayed behind when its foreground destination closes.
    if (displayed && this.narrow && this.activePaneId === paneId) this.activePaneId = this._groupOf(remaining)!.paneId;
    if (!displayed && wasActive && this.sidePaneId !== null) this._collapseDisplay(paneId === this.sidePaneId ? 'pinned' : 'side', after);
  }

  /**
   * Back to one page: the side pane's pages become ordinary tabs right after the pinned one. `declined`: the user
   * separated them (拆开) — both pages and the session remember it. `fill`: which of the two is in front afterwards.
   */
  unpair(opts: { declined?: boolean; fill?: 'pinned' | 'side' } = {}): void {
    const workspace = opts.declined && this.chatWorkspacePanes;
    if (workspace) {
      if (this.chatWorkspaceMode === 'split') this.setChatToolLayout(this.activePaneId === workspace.chat.paneId ? 'hidden' : 'full');
      return;
    }
    const pair = this.pair;
    const displayed = this.isPairVisible;
    this._pair = null;
    // Separating a background pair does not rearrange the unrelated contents still on screen.
    if (displayed || !pair || opts.fill) this._collapseDisplay(opts.fill ?? (opts.declined && this.activePaneId !== this.sidePaneId ? 'pinned' : 'side'));
    if (!opts.declined) return;
    this.pairDeclined = true;
    this._rememberSeparatedPair(pair);
  }

  private _rememberSeparatedPair(pair: PaneLayoutStore<R>['pair']): void {
    for (const id of [pair?.pinned, pair?.side]) if (id) this._displaced.delete(id);
    for (const id of [pair?.pinned, pair?.side]) {
      const entry = id ? this._groupOf(id)?.pane.entries.get(id) : undefined;
      if (entry) this._rememberPlacement(entry, 'separate');
    }
  }

  /**
   * Collapse the displayed panes without changing a different pair recorded in the background. The side's pages go back
   * right after the pinned page; `fill: 'side'` after the pinned page left the strip (closed, in a window): into its place,
   * right after `left` (null: first) — the main pane's front has already moved on to a neighbour by then.
   */
  private _collapseDisplay(fill: 'pinned' | 'side', left?: string | null): void {
    const side = this.sideGroup;
    if (!side) return;
    const main = this.mainGroup;
    const pinned = main.pane.resolvedActiveTabId;
    const front = fill === 'pinned' ? pinned : side.pane.resolvedActiveTabId;
    const anchor = fill === 'side' && left !== undefined ? left : pinned;
    for (const id of [...side.pane.tabOrder]) this._move(id, main, anchor);
    this.closePane(side.paneId);
    if (front) main.pane.activeTabId = front;
    this.activePaneId = main.paneId;
  }

  private _groupOf(tabId: string): Pane<R> | undefined {
    return this.groups.find((g) => g.pane.entries.has(tabId));
  }

  /** Detach + adopt: the resource survives unchanged, no lifecycle calls. `after`: insert right after that tab (null: first). */
  private _move(tabId: string, to: Pane<R>, after?: string | null): void {
    const from = this._groupOf(tabId);
    if (!from || from === to) return;
    const detached = from.pane.detachTab(tabId);
    if (!detached) return;
    const at = after ? to.pane.tabOrder.indexOf(after) : -1;
    const insertBeforeTabId = after === null ? to.pane.tabOrder[0] : at === -1 ? undefined : to.pane.tabOrder[at + 1];
    to.pane.adoptEntry(detached.entry, detached.resource, { insertBeforeTabId, activate: false, shown: detached.shown });
  }

  closePane(paneId: string): void {
    if (this._closing.get()?.paneId !== paneId) this._finishClosing();
    if (this.groups.length <= 1) return;

    const index = this.groups.findIndex((g) => g.paneId === paneId);
    if (index === -1) return;

    const closing = this.groups[index];
    const pair = this.pair;
    if (pair && (closing.pane.entries.has(pair.pinned) || closing.pane.entries.has(pair.side))) this._pair = null;
    // the one pane left is no side (❌ main and side at once)
    if (this.sidePaneId === paneId || this.groups.length === 2) this.sidePaneId = null;
    for (const entry of closing.pane.entries.values()) this._rememberPlacement(entry, 'beside');
    // Focus goes to the pane that takes its place in the walk order: the next one, or the previous at the end.
    const adjacentId =
      neighbourInOrder(this.layout, paneId, 'after') ?? neighbourInOrder(this.layout, paneId, 'before');

    this._autoCloseDisposers.get(paneId)?.();
    this._autoCloseDisposers.delete(paneId);
    this._lastPersistentActiveTabIds.delete(paneId);

    closing.pane.dispose();

    this.groups.splice(index, 1);
    this.layout = removePane(this.layout, paneId);
    this._syncGroupOrder();

    if (this.activePaneId === paneId && adjacentId) {
      this.activePaneId = adjacentId;
    }
  }

  /**
   * A tab dropped: an edge pairs with that page; a center replaces it, or swaps two visible pages.
   * Dropping the side among the tabs separates it; within the strip = reorder.
   */
  handleDragEnd(draggedTabId: string, overId: string): void {
    this._finishClosing();
    const fromGroup = this._groupOf(draggedTabId);
    if (!fromGroup) return;

    const workspace = this.chatWorkspacePanes;
    const isTool = workspace?.tools === fromGroup;
    if (overId.startsWith(CHAT_TOOL_DROP_PREFIX)) {
      if (!workspace || !isTool || this.chatWorkspaceMode !== 'full') return;
      for (const side of ['left', 'right'] as const) {
        if (overId === chatToolDropId(side, workspace.chat.paneId)) this.moveChatToolGroup(draggedTabId, side);
      }
      return;
    }

    const edgeDrop = parseEdgeDrop(overId);
    if (edgeDrop) {
      if (this.allowsTabEdgeDrop(edgeDrop.paneId, draggedTabId, edgeDrop.edge)) this.splitPane(edgeDrop.paneId, edgeDrop.edge, draggedTabId);
      return;
    }

    const dropPane = overId.startsWith('pane-content-') ? overId.slice('pane-content-'.length) : undefined;
    if (dropPane !== undefined) {
      if (isTool) return;
      this._dropOnPaneContent(fromGroup, draggedTabId, dropPane);
      return;
    }
    if (isTool) {
      const tools = fromGroup;
      const to = overId === `pane-drop-${tools.paneId}` ? tools.pane.tabOrder.length - 1 : tools.pane.tabOrder.indexOf(overId);
      if (to >= 0) tools.pane.reorderTabs(tools.pane.tabOrder.indexOf(draggedTabId), to);
      return;
    }
    this._orderDroppedTab(fromGroup, draggedTabId, overId);
  }

  private _dropOnPaneContent(fromGroup: Pane<R>, draggedTabId: string, dropPane: string): void {
    const target = this.groups.find((group) => group.paneId === dropPane);
    if (!target || target.pane.resolvedActiveTabId === draggedTabId) return;
    const replaced = target.pane.resolvedActiveTabId;
    if (fromGroup !== target && fromGroup.pane.resolvedActiveTabId === draggedTabId && replaced) {
      this._move(replaced, fromGroup);
      fromGroup.pane.activeTabId = replaced;
    }
    this._move(draggedTabId, target);
    target.pane.activeTabId = draggedTabId;
    const other = this.groups.find((group) => group !== target)?.pane.resolvedActiveTabId;
    if (other) this.pairWith(other, draggedTabId, { by: 'user' });
    this.activePaneId = target.paneId;
  }

  private _orderDroppedTab(fromGroup: Pane<R>, draggedTabId: string, overId: string): void {
    const pair = this.pair;
    if (pair && draggedTabId === pair.side) {
      this.unpair();
      for (const id of [pair.pinned, pair.side]) this._displaced.delete(id);
    } else if (fromGroup.paneId === this.sidePaneId) {
      this._move(draggedTabId, this.mainGroup);
    }
    const pane = this.mainGroup.pane;
    const fromIdx = pane.tabOrder.indexOf(draggedTabId);
    const toIdx = overId.startsWith('pane-drop-') ? pane.tabOrder.length - 1 : pane.tabOrder.indexOf(overId);
    if (fromIdx !== -1 && toIdx !== -1) pane.reorderTabs(fromIdx, toIdx);
  }

  setActiveGroup(paneId: string): void {
    const single = this.chatWorkspaceSinglePaneId;
    if ((!single || single === paneId) && this.groups.some((g) => g.paneId === paneId)) {
      this.activePaneId = paneId;
    }
  }

  /** The shares of the outermost cut (one entry per pane while the panes only stand side by side). */
  get paneSizes(): number[] {
    return this.layout.type === 'split' ? this.layout.sizes : [100];
  }

  /** The pair's cut, if `splitId` is it, with the side page's pane's index there. */
  private _pairCut(splitId: string): number | undefined {
    const layout = this.layout;
    if (!this._shownPair || layout.type !== 'split' || layout.id !== splitId) return undefined;
    const at = layout.children.findIndex((child) => child.type === 'pane' && child.paneId === this.sidePaneId);
    return at >= 0 ? at : undefined;
  }

  /** A divider dragged: on the pair's cut, the side page's own width from now on (seated by `_seatSide`); else that cut's shares. */
  setSplitSizes(splitId: string, sizes: readonly number[]): void {
    const at = this._pairCut(splitId);
    if (at === undefined) this.layout = setSplitSizes(this.layout, splitId, sizes);
    else {
      this._sideShares.set(this._shownPair!.side, sizes[at]);
      this._seatShown();
    }
  }

  /** A divider double-clicked: on the pair's cut the side page forgets its dragged width (`side-width.ts`); else even shares. */
  equalizeSplit(splitId: string): void {
    if (this._pairCut(splitId) === undefined) this.layout = equalizeSplit(this.layout, splitId);
    else {
      this._sideShares.delete(this._shownPair!.side);
      this._seatShown();
    }
  }

  /** How wide the pair's panes are together, as measured (null until the tree has been). */
  private _pairExtent(): number | null {
    return this.dimensions?.width ?? null;
  }

  private _sideWidthOf(tabId: string): number | undefined {
    const entry = this._groupOf(tabId)?.pane.entries.get(tabId);
    return entry && this._registry.has(entry.kind) ? this._registry.get(entry.kind).sideWidth?.(entry.state as never) : undefined;
  }

  /**
   * The pair's cut (the outermost, two panes across) at the side page's own width (@@@side-width): its dragged share,
   * else the page that declares its width (the side first) at that width, else half each. Not measured yet, a declared
   * width cannot be a share: half each.
   */
  private _ownSizes(pinned: string, side: string, extent: number | null): number[] | null {
    const layout = this.layout;
    if (layout.type !== 'split' || layout.orientation !== 'horizontal' || layout.children.length !== 2) return null;
    const dragged = this._sideShares.get(side);
    const declared = dragged === undefined && extent ? [side, pinned].map((tabId) => ({ tabId, px: this._sideWidthOf(tabId) })).find(({ px }) => px !== undefined) : undefined;
    const share = dragged ?? (declared ? declaredShare(declared.px!, extent!) : 50);
    const paneId = this._groupOf(declared?.tabId ?? side)?.paneId;
    return layout.children.map((child) => (child.type === 'pane' && child.paneId === paneId ? share : 100 - share));
  }

  /**
   * @@@seat-side - the one place the pair's cut gets its shares: every way a page comes to the side (opened, pushed out
   * and back, its tab brought to the front, its tab turned into it in place, a tool group dropped on an edge, a restart,
   * the divider let go or double-clicked) ends here, so no path can give a page another page's width
   * (pane-side-width.test.ts walks each one).
   * Left as it is (the same object) when it is already there.
   */
  private _seatSide(pinned: string, side: string, extent = this._pairExtent()): void {
    const own = this._ownSizes(pinned, side, extent);
    const layout = this.layout;
    if (own && layout.type === 'split' && own.some((share, at) => share !== layout.sizes[at])) this.layout = { ...layout, sizes: own };
  }

  private _seatShown(): void {
    const pair = this._shownPair;
    if (pair) this._seatSide(pair.pinned, pair.side);
  }

  /** All opens name their source. No cardinality lookup, anchor inference or tab moving happens here. */
  open<K extends KindOf<R>>(kind: K, args: OpenArgsOf<R, K>, config: TabOpenOptions): string | undefined;
  open(kind: string, args: Record<string, unknown>, config: TabOpenOptions): string | undefined;
  open(kind: string, args: Record<string, unknown>, config: TabOpenOptions): string | undefined {
    if (!this._registry.has(kind)) return;
    if (config.from !== null && ![...this.groups, ...this.windowPanes.values()].some(({ pane }) => pane.entries.has(config.from!))) return;
    const def = this._registry.get(kind) as AnyTabProvider;
    const state: unknown = def.onBeforeOpen ? def.onBeforeOpen(args as never, this._ctx) : args;
    if (state !== null) return this._openFrom(kind, state, config);
  }

  /**
   * The person asks for a page (「+」, an empty pane, a command): beside the page in the current pane, so what they
   * are reading stays. Already open = shown. A page or session that says separate = a tab in the strip. Paired: it takes
   * the other pane, and closing it brings back what it replaced (`@@@displaced`). `askedIn`: the pane asking. A window holds one
   * page and has no pair, so a page asked for there replaces it in that window, with a way back.
   */
  openBeside<K extends KindOf<R>>(kind: K, args: OpenArgsOf<R, K>, askedIn?: string): string | undefined;
  openBeside(kind: string, args: Record<string, unknown>, askedIn?: string): string | undefined;
  openBeside(kind: string, args: Record<string, unknown>, askedIn?: string): string | undefined {
    const inWindow = askedIn === undefined ? undefined : this.windowPanes.get(askedIn)?.pane.resolvedActiveTabId;
    if (inWindow) return this.open(kind, args, { from: inWindow, intent: 'navigate' });
    return this.open(kind, args, { from: this.focusedPane.resolvedActiveTabId ?? null, intent: 'beside' });
  }

  private _placementId(kind: string, state: unknown): string {
    const place = this._ctx.place;
    const container = place?.kind === 'session' ? `session:${place.sessionId}` : place?.kind === 'chat' ? `chat:${place.chatId}` : this._ctx.viewId;
    const provider = this._registry.get(kind);
    return `${container}\u0000${kind}\u0000${provider.placementKey?.(state as never) ?? provider.resourceKey(state as never)}`;
  }

  private _rememberPlacement(entry: TabEntry, placement: 'separate' | 'beside'): void {
    const pages = [...(entry.history?.pages ?? []), { kind: entry.kind, state: entry.state }];
    for (const page of pages) {
      if (!this._registry.has(page.kind) || this._registry.get(page.kind).conversation) continue;
      this._placementMemory.write(this._placementId(page.kind, page.state), placement);
    }
  }

  /**
   * Where an open lands (spec session-page「并排」, owner 11-05): clicked inside a page = that tab navigates in place;
   * from a conversation (or asked `beside`) = beside the current pane, unless that page or this session says separate;
   * otherwise a tab in the strip. Already open = that tab is shown, never a second one.
   */
  private _openFrom(kind: string, state: unknown, config: TabOpenOptions): string | undefined {
    this._finishClosing();
    const source = this._sourcePaneForOpen(config.from);
    if (typeof config.from === 'string' && !source) return;
    const from = source && config.from ? source.pane.entries.get(config.from) : undefined;
    const intent = config.intent ?? 'navigate';
    const activate = config.activate ?? true;
    const { conversation, remembered, open, own, pageRemembered, inLayout, chatWorkspace } =
      this._resolveOpenPlacement(kind, state, from, source, intent, config.inPlace);
    if (from && this._canNavigateFromSource(intent, from, conversation, own, pageRemembered, inLayout, open)) {
      return this._navigateFromSource(source!, from, kind, state, config, activate);
    }

    const beside = this._opensBesideSource(inLayout, intent, conversation, remembered);
    this._updateOpenEntry(open, from, conversation, state);
    // Background results only record their source pair. Revealing one later uses the pane current at that moment.
    const focused = this.focusedPane.resolvedActiveTabId;
    const current = !activate && from ? from.tabId : focused;
    const tabId = open?.tabId || this._openTabForPlacement(kind, state, from, chatWorkspace);
    if (!tabId) return;
    this._showOpenedTab(tabId, current, focused, chatWorkspace, from, activate, beside);
    if (config.viewState) this._groupOf(tabId)?.pane.setPageViewState(tabId, config.viewState);
    if (activate) this.focusedPane.focusActiveContent();
    return tabId;
  }

  private _sourcePaneForOpen(tabId: TabOpenOptions['from']): Pane<R> | WindowPane | undefined {
    const panes = [...this.groups, ...this.windowPanes.values()];
    return typeof tabId === 'string'
      ? panes.find((group) => group.pane.entries.has(tabId))
      : undefined;
  }

  private _resolveOpenPlacement(
    kind: string, state: unknown, from: TabEntry | undefined,
    source: Pane<R> | WindowPane | undefined,
    intent: NonNullable<TabOpenOptions['intent']>, inPlace: TabOpenOptions['inPlace'],
  ) {
    const conversation = from && this._registry.has(from.kind) && this._registry.get(from.kind).conversation === true;
    // How this page was last shown (owner 11-03: separate stays separate, beside stays beside). `inPlace`: a way into this
    // tab's own place, which beside would take the conversation out of the pair for.
    const shownBefore = intent !== 'newTab' ? this._placementMemory.read(this._placementId(kind, state)) : undefined;
    const remembered = inPlace && shownBefore === 'beside' ? undefined : shownBefore;
    // Already open = that tab is shown (spec 「同一页已经开着」, owner 10-24: one resource, one tab); an explicit new tab
    // is a context of its own.
    const key = this._registry.get(kind).resourceKey(state as never);
    const open = intent === 'newTab' ? undefined : this.groups.flatMap(({ pane }) => [...pane.entries.values()])
      .find((entry) => entry.kind === kind && this._registry.get(kind).resourceKey(entry.state as never) === key);

    // A page this tab already went through is the tab's own (a file's 阅读 and 编辑): where it was last shown does not move it.
    const own = from && source!.pane.navigationOf(from.tabId)!.pages.some((page) => page.kind === kind && this._registry.get(kind).resourceKey(page.state as never) === key);
    // A placement shared by the kind says where a new tab lands, not where this page was: a link inside a page still goes in place.
    const pageRemembered = this._registry.get(kind).placementKey ? undefined : remembered;
    const inLayout = !source || this.groups.includes(source as Pane<R>);
    const chatWorkspace = inLayout ? this.chatWorkspacePanes : undefined;
    return { conversation, remembered, open, own, pageRemembered, inLayout, chatWorkspace };
  }

  private _navigateFromSource(source: Pane<R> | WindowPane, from: TabEntry, kind: string, state: unknown, config: TabOpenOptions, activate: boolean): string {
    source.pane.navigate(from.tabId, kind, state, config.viewState);
    if (activate) {
      if (this.groups.includes(source as Pane<R>) && this.chatWorkspaceMode !== 'hidden') this.activePaneId = source.paneId;
      source.pane.activeTabId = from.tabId;
      // A resident source guest lives outside the pane DOM. Hand input to its replacement after navigation, never
      // while close confirmation is pending.
      if (source.pane.entries.get(from.tabId) !== from) source.pane.focusActiveContent();
    }
    return from.tabId;
  }

  private _canNavigateFromSource(
    intent: NonNullable<TabOpenOptions['intent']>, from: TabEntry, conversation: boolean | undefined,
    own: boolean | undefined, pageRemembered: 'separate' | 'beside' | undefined,
    inLayout: boolean, open: TabEntry | undefined,
  ): boolean {
    return intent === 'navigate' && !conversation && (own || !pageRemembered || !inLayout) && (!open || open === from);
  }

  private _opensBesideSource(
    inLayout: boolean, intent: NonNullable<TabOpenOptions['intent']>,
    conversation: boolean | undefined, remembered: 'separate' | 'beside' | undefined,
  ): boolean | undefined {
    const separate = this.pairDeclined || remembered === 'separate';
    return inLayout && !separate && (intent === 'beside' || (intent === 'navigate' && (conversation || remembered === 'beside')));
  }

  private _updateOpenEntry(open: TabEntry | undefined, from: TabEntry | undefined, conversation: boolean | undefined, state: unknown): void {
    // Shown again from another page: that page is now its 上一页 (owner 10-24: how it was opened only gives it a Back).
    if (open && from && !conversation && open !== from) open.openerTabId = from.tabId;
    // The same page asked again: the latest ask wins (#7257) — e.g. a newer message carrying the same file.
    if (open && open !== from) open.state = state;
  }

  private _openTabForPlacement(
    kind: string, state: unknown, from: TabEntry | undefined, chatWorkspace: PaneLayoutStore<R>['chatWorkspacePanes'],
  ): string | undefined {
    const main = (chatWorkspace?.tools ?? this.mainGroup).pane;
    return main.openWithState(kind, state, { activate: false, after: from && main.entries.has(from.tabId) ? from.tabId : undefined, openerTabId: from?.tabId });
  }

  private _showOpenedTab(
    tabId: string, current: string | undefined, focused: string | undefined,
    chatWorkspace: PaneLayoutStore<R>['chatWorkspacePanes'],
    from: TabEntry | undefined, activate: boolean, beside: boolean | undefined,
  ): void {
    const target = this._groupOf(tabId)!;
    const onScreen = target.pane.resolvedActiveTabId === tabId;
    if (chatWorkspace && tabId !== this.primaryChatTabId) {
      if (activate || !chatWorkspace.tools) this._selectChatWorkspaceTab(tabId, activate);
    } else {
      if (beside && current && current !== tabId && !onScreen) {
        this.pairWith(current, tabId, { activate: activate || from?.tabId === focused });
      } else if (activate && !(onScreen && beside)) {
        target.pane.setActiveTab(tabId);
      }
      // A narrow view draws one pane: an explicit open must reveal its destination there.
      if (activate && beside && this.narrow) this.activePaneId = this._groupOf(tabId)!.paneId;
    }
  }

  isOpen(kind: string, key: string): boolean {
    return this.groups.some((g) => g.pane.hasOpenKey(kind, key));
  }

  /** Returns true if the active tab in the focused pane matches kind + resourceKey. */
  isActiveInFocusedPane(kind: string, key: string): boolean {
    return this.focusedPane.activeMatches(kind, key);
  }

  /** Returns true if any pane's active tab matches kind + resourceKey. */
  isActiveInAnyPane(kind: string, key: string): boolean {
    return this.groups.some((g) => g.pane.activeMatches(kind, key));
  }

  get snapshot(): TabGroupsSnapshot {
    const retained = this._retainedPaneSnapshots();

    const activeGroupId = retained.some(
      ({ group }) => group.paneId === this._lastPersistentActivePaneId
    )
      ? this._lastPersistentActivePaneId
      : (retained[0]?.group.paneId ?? this.activePaneId);

    const retainedIds = retained.map(({ group }) => group.paneId);
    const layout = layoutFor(retainedIds, snapshotOf(this.layout));
    const retainedTabs = new Set(retained.flatMap(({ tabManager }) => tabManager.tabs.map((tab) => tab.tabId)));
    const pair = this._pair;
    const primary = this.primaryChatTabId;
    const chatToolLayout = this.chatToolLayout;
    return {
      ...(primary && retainedTabs.has(primary) && retainedTabs.size > 1 && chatToolLayout && chatToolLayout !== 'empty'
        ? { chatToolLayout } : {}),
      groups: retained.map(({ group, tabManager }) => ({
        groupId: group.paneId,
        tabManager,
      })),
      activeGroupId,
      // Read by builds from before panes could stack: the outermost cut's shares when it is one flat row, else even.
      paneSizes:
        layout.type === 'split' && layout.orientation === 'horizontal' && layout.children.length === retainedIds.length
          ? [...layout.sizes]
          : evenSizes(retainedIds.length),
      layout: snapshotOf(layout),
      ...(this.sidePaneId !== null && retainedIds.includes(this.sidePaneId) ? { sideGroupId: this.sidePaneId } : {}),
      pair: pair && retainedTabs.has(pair.pinnedTabId) && retainedTabs.has(pair.sideTabId) ? pair : null,
      ...(this._displaced.size > 0 ? { displaced: Object.fromEntries(this._displaced) } : {}),
      ...(this._sideShares.size > 0 ? { sideShares: Object.fromEntries([...this._sideShares].filter(([tabId]) => retainedTabs.has(tabId))) } : {}),
    };
  }

  private _retainedPaneSnapshots() {
    const projected = this.groups.map((group, index) => ({
      group,
      index,
      tabManager: this._projectPaneSnapshot(group),
    }));
    // 单独成窗的页签记回原来那一格(那一格没了就记在第一格):窗随主窗重载而关,读回来它在原处。
    for (const windowPane of this.windowPanes.values()) {
      const tabs = windowPane.pane.snapshot.tabs;
      if (tabs.length === 0 || projected.length === 0) continue;
      const home = projected.find(({ group }) => group === this.mainGroup) ?? projected[0];
      home.tabManager = { ...home.tabManager, tabs: [...home.tabManager.tabs, ...tabs] };
    }
    let retained = projected.filter(
      ({ group, tabManager }) => tabManager.tabs.length > 0 || group.pane.tabOrder.length === 0
    );
    if (retained.length === 0 && projected[0]) retained = [projected[0]];
    return retained;
  }

  restoreSnapshot(input: TabGroupsSnapshot): void {
    const snapshot = input;
    for (let i = 1; i < this.groups.length; i++) {
      this.groups[i].pane.dispose();
    }
    this.groups.splice(0, this.groups.length);

    // a pane saved without tabs does not come back
    const kept = snapshot.groups.filter((g) => g.tabManager.tabs.length > 0);
    const groups = kept.length > 0 ? kept : snapshot.groups.slice(0, 1);
    for (const g of groups) {
      const pane = this._createPaneStore(g.groupId);
      pane.restoreSnapshot(g.tabManager);
      this.groups.push({ paneId: g.groupId, pane });
      this._registerAutoClose(g.groupId, pane);
    }

    this.activePaneId = groups.some((g) => g.groupId === snapshot.activeGroupId)
      ? snapshot.activeGroupId
      : (groups[0]?.groupId ?? this.activePaneId);
    this._lastPersistentActivePaneId = this.activePaneId;
    this._lastPersistentActiveTabIds.clear();
    for (const group of groups) {
      this._lastPersistentActiveTabIds.set(group.groupId, group.tabManager.activeTabId);
    }

    this.layout = layoutFor(
      groups.map((g) => g.groupId),
      snapshot.layout,
      snapshot.paneSizes
    );
    this._syncGroupOrder();
    this._restorePair(snapshot.sideGroupId);
    if (snapshot.pair !== undefined) {
      const pair = snapshot.pair;
      const pinnedIn = pair && this._groupOf(pair.pinnedTabId);
      // A pair naming a closed page, or its pinned page on the side (roles swapped), gives way to the pair just seated.
      const seated = pinnedIn && pinnedIn !== this.sideGroup;
      if (!pair || (pair.pinnedTabId !== pair.sideTabId && seated && this._groupOf(pair.sideTabId))) this._pair = pair;
    }
    const open = new Set(this.groups.flatMap(({ pane }) => pane.tabOrder));
    this._displaced.replace(Object.entries(snapshot.displaced ?? {}).filter(([tabId, record]) => open.has(tabId) && open.has(record.tabId)));
    this._sideShares.replace(Object.entries(snapshot.sideShares ?? {}).filter(([tabId, share]) => open.has(tabId) && Number.isFinite(share)));
    this._restoreChatToolLayout(snapshot.chatToolLayout);
    // Not measured yet: the first measurement seats it (setDimensions); a declared width needs the extent.
    if (this._pairExtent()) this._seatShown();
  }

  /**
   * A saved layout of several panes (every v3 save, any pane tree) comes back as one strip. The pane holding the
   * primary chat is the main one (a save with the chat on the side had its roles swapped); else a saved pair names its
   * side; else the pane holding the conversation (else the first) is the main one and the focused other pane's page in
   * front is the side. Every other tab joins the main strip. Left/right and the shares are kept (spec 「以前分好几栏的」).
   */
  private _restorePair(savedSide?: string): void {
    this.sidePaneId = null;
    this._pair = null;
    if (this.groups.length < 2) return;
    const order = paneOrder(this.layout);
    const savedSizes = this._savedPairSizes();
    const main = this._restoredMainGroup(savedSide);
    const side = this.groups.find((g) => g !== main && g.paneId === this.activePaneId && g.pane.tabOrder.length > 0) ?? this.groups.find((g) => g !== main && g.pane.tabOrder.length > 0);
    const sideTab = side?.pane.resolvedActiveTabId;
    this._mergeIntoMain(main, side);
    if (!side || !sideTab) return;
    this.sidePaneId = side.paneId;
    const pinned = main.pane.resolvedActiveTabId;
    if (pinned) this._pair = { pinnedTabId: pinned, sideTabId: sideTab };
    const sideFirst = order.indexOf(side.paneId) < order.indexOf(main.paneId);
    this.layout = insertBeside(paneLeaf(main.paneId), main.paneId, side.paneId, sideFirst ? 'left' : 'right');
    if (savedSizes && this.layout.type === 'split') this.layout = setSplitSizes(this.layout, this.layout.id, savedSizes);
    this._syncGroupOrder();
    if (this.activePaneId !== side.paneId) this.activePaneId = main.paneId;
  }

  /** The shares of a saved side-by-side layout of exactly two panes; else none. */
  private _savedPairSizes() {
    return this.layout.type === 'split' && this.layout.orientation === 'horizontal' && this.layout.children.length === 2 ? this.layout.sizes : null;
  }

  /** _restorePair's main pane: the primary chat's, else the one a saved pair did not name as side, else the conversation's, else the first. */
  private _restoredMainGroup(savedSide: string | undefined): Pane<R> {
    const primary = this.primaryChatTabId;
    return (primary ? this._groupOf(primary) : undefined)
      ?? (savedSide !== undefined ? this.groups.find((g) => g.paneId !== savedSide) : undefined)
      ?? this.groups.find(({ pane }) => [...pane.entries.values()].some((entry) => this._registry.has(entry.kind) && this._registry.get(entry.kind).conversation))
      ?? this.groups[0];
  }

  /** Every tab outside the main and side panes joins the main strip; those panes close. */
  private _mergeIntoMain(main: Pane<R>, side: Pane<R> | undefined): void {
    for (const group of this.groups) {
      if (group === main || group === side) continue;
      for (const id of [...group.pane.tabOrder]) this._move(id, main);
    }
    for (const group of [...this.groups]) if (group !== main && group !== side) this.closePane(group.paneId);
  }

  hydrate(fallback?: unknown): boolean {
    const saved = this._persistor?.load(fallback);
    if (saved) {
      this.restoreSnapshot(saved);
      return true;
    }
    return false;
  }

  startPersistence(): void {
    if (!this._persistor) return;
    this._persistDisposer?.();
    this._persistDisposer = this._persistor.start(() => this.snapshot);
  }

  stopPersistence(): void {
    this._persistDisposer?.();
    this._persistDisposer = null;
  }

  dispose(): void {
    this._activeTabDisposer();
    this._chatToolDisposer?.();
    this.stopPersistence();
    for (const disposer of this._autoCloseDisposers.values()) {
      disposer();
    }
    this._autoCloseDisposers.clear();
    for (const { pane } of this.groups) {
      pane.dispose();
    }
    for (const { pane } of this.windowPanes.values()) {
      pane.dispose();
    }
    this._windowPanes.clear();
  }

  private _createPane(): Pane<R> {
    const paneId = crypto.randomUUID();
    const pane = this._createPaneStore(paneId);
    this._registerAutoClose(paneId, pane);
    return { paneId, pane };
  }

  private _createPaneStore(paneId: string): PaneStore<R> {
    return new PaneStore<R>(this._registry, this._ctx, {
      layoutOpener: (kind, args, config) => this.open(kind, args, config),
      isViewActive: () => this._isViewActiveBox.get() && this.isPaneShown(paneId),
      layoutSplitter: {
        closesPane: action((tabId: string, close: () => void) => this._closesPane(paneId, tabId, close)),
        tabClosing: (entry) => {
          const pair = this.pair;
          const paired = pair && (entry.tabId === pair.pinned || entry.tabId === pair.side);
          this._rememberPlacement(entry, paired || this.sidePaneId !== null ? 'beside' : 'separate');
        },
        // Closing the pinned page = the side fills (closing the side closes its pane): 关掉一页 ≠ 拆开.
        tabRemoved: (tabId, wasActive, after) => this._tabRemoved(paneId, tabId, wasActive, after),
        kindChanged: action((tabId: string) => this._kindChanged(tabId)),
        // Selecting a tab is explicit focus movement; opening a page uses _openFrom instead.
        activating: (tabId) => this._activateInPane(paneId, tabId),
        windowOpener: (tabId) => this.windowOpener?.(tabId) ?? null,
        split: (tabId) => { this.splitPane(paneId, 'right', tabId); },
        splitBlocked: (tabId) => this.splitBlocked(paneId, tabId, 'right'),
        entryForTab: (tabId) => this.groups.map(({ pane }) => pane.entries.get(tabId)).find(Boolean),
        stripTabIds: () => {
          const tools = this.chatWorkspacePanes?.tools;
          return tools?.paneId === paneId ? tools.pane.tabOrder : this.stripTabIds;
        },
        // One page at a time with the tools shown (their full view, or narrow): the conversation is the shared strip's first
        // tab (ChatWorkspaceChrome), so it is in reach.
        inReach: (tabId) => this._isTabOnScreen(tabId) || (tabId === this.primaryChatTabId
          && (this.chatWorkspaceMode === 'full' || this.chatWorkspaceMode === 'split' && this.narrow)),
        revealTab: (tabId) => {
          const group = this._groupOf(tabId);
          if (!group) return false;
          group.pane.setActiveTab(tabId);
          group.pane.focusActiveContent();
          return true;
        },
        hasSibling: () => this.groups.length > 1,
        isFocusedPane: () => this.activePaneId === paneId,
        focusedPane: () => this.focusedPane,
        pairRole: (tabId) => {
          const pair = this.pair;
          if (!pair || (tabId !== pair.pinned && tabId !== pair.side)) return undefined;
          const sideFirst = paneOrder(this.layout)[0] === this.sidePaneId;
          return (tabId === pair.side) === sideFirst ? 'start' : 'end';
        },
        pairSide: () => (paneId === this.sidePaneId ? undefined : this.sideGroup),
        isSide: () => paneId === this.sidePaneId,
        separatePair: () => this.unpair({ declined: true }),
      },
    });
  }

  private _activateInPane(paneId: string, tabId: string): boolean {
    if (this._selectChatWorkspaceTab(tabId)) return true;
    const pair = this.pair;
    if (pair && (tabId === pair.pinned || tabId === pair.side)) {
      const current = this.focusedPane.resolvedActiveTabId;
      if (!this.isPairVisible && current && current !== tabId) this.pairWith(current, tabId);
      else this.pairWith(pair.pinned, pair.side, { by: 'restore' });
      this.activePaneId = this._groupOf(tabId)!.paneId;
      return true;
    }
    if (this.sidePaneId !== null) {
      const current = this.focusedPane.resolvedActiveTabId;
      if (current && current !== tabId) {
        this.pairWith(current, tabId, { focus: true });
        return true;
      }
    }
    this.activePaneId = paneId;
    return false;
  }

  private _isTabOnScreen(tabId: string): boolean {
    if (!this.chatWorkspaceMode) return !this.narrow && (this._shownPair?.pinned === tabId || this._shownPair?.side === tabId);
    const group = this._groupOf(tabId);
    return !!group && this.isPaneShown(group.paneId) && group.pane.resolvedActiveTabId === tabId;
  }

  private _isPersistentTab(pane: PaneStore<R>, tabId: string | undefined): boolean {
    if (!tabId) return true;
    const entry = pane.entries.get(tabId);
    if (!entry || !pane.registry.has(entry.kind)) return true;
    return pane.registry.get(entry.kind).isPersistent?.(entry.state as never) !== false;
  }

  private _projectPaneSnapshot(group: Pane<R>): TabManagerSnapshot {
    const snapshot = group.pane.snapshot;
    if (this._isPersistentTab(group.pane, group.pane.resolvedActiveTabId)) return snapshot;

    const lastPersistentTabId = this._lastPersistentActiveTabIds.get(group.paneId);
    if (!snapshot.tabs.some((tab) => tab.tabId === lastPersistentTabId)) return snapshot;
    return { ...snapshot, activeTabId: lastPersistentTabId };
  }

  private _registerAutoClose(paneId: string, pane: PaneStore<R>): void {
    const disposer = reaction(
      () => pane.tabOrder.length,
      (length) => {
        if (length === 0 && this.groups.length > 1) {
          this.closePane(paneId);
        }
      }
    );
    this._autoCloseDisposers.set(paneId, disposer);
  }

  /** `groups` in the layout's walk order (top-left to bottom-right): what lists and 'left' / 'right' read. */
  private _syncGroupOrder(): void {
    const order = paneOrder(this.layout);
    const rank = new Map(order.map((id, index) => [id, index]));
    const sorted = [...this.groups].sort(
      (a, b) => (rank.get(a.paneId) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.paneId) ?? Number.MAX_SAFE_INTEGER)
    );
    this.groups.splice(0, this.groups.length, ...sorted);
  }
}
