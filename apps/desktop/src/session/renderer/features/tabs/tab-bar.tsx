import { observer } from 'mobx-react-lite';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, Minimize2 } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu';
import { MenuItem, MenuSearch, searchableMenuClassName, useMenuSearch } from '@/components/ui/Menu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import { useBlockFrameGrip } from '@renderer/app/block-frame-context';
import { RESTORE_LANE_FOLLOWER } from '@renderer/lib/components/titlebar/shell-restore-lane';
import { isStripOverflowing, readStripTabs, wheelToHorizontal, type StripTabEntry } from './tab-bar/tab-overflow';
import { readRendererPlatform, shellRestoreLane, WINDOW_CONTROL_BAR_HEIGHT_PX } from '@/lib/window-chrome';
import { PaneValueProvider, usePaneContext } from '@renderer/features/tabs/pane-context';
import { PaneDropZone } from './tab-bar/draggable-tab';
import { SESSION_TAB_HEIGHT_PX } from './tab-bar/tab-chip';
import { isUnavailableTabResource, UnavailableTabBarItem } from './unavailable-tab';
import { TabStripMotion } from './tab-bar/tab-motion';
import { useTabOrderPreview } from './tab-bar/use-tab-order-preview';
import { tabFullscreen } from './tab-fullscreen';

export const TabBar = observer(function TabBar({
  tabTrailingSlot,
  actionsSlot,
  reserveShellRestoreLane,
  leadingReservePx,
  frameStart,
  toolsOnly = false,
  leadingTabsSlot,
  selectedTabId,
}: {
  toolsOnly?: boolean;
  leadingTabsSlot?: ReactNode;
  selectedTabId?: string;
  /** Rendered immediately after the last tab, before the flexible drop zone. */
  tabTrailingSlot?: ReactNode;
  /** 左端还要让出多宽(单独成窗时让开 mac 的红绿灯)。见 <TabStripShell>。 */
  leadingReservePx?: number;
  /** 这条是一块的第一条:最左那一点放这一块的 ⋮⋮,见 <TabStripShell>。 */
  frameStart?: boolean;
  /** Fixed pane-level controls aligned to the far edge of the bar. */
  actionsSlot?: ReactNode;
  /** 这条页签条是不是贴着主内容区左缘(左边再无聊天栏/分栏)。见 <TabStripShell>。 */
  reserveShellRestoreLane?: boolean;
}) {
  const { paneId, pane, isFocusedPane } = usePaneContext();
  // 并排时另一页在它自己那一格里,页签画在这条页签条上、紧跟钉住那枚(一条会话只有一条页签条,spec session-page「并排」)。
  const side = toolsOnly ? undefined : pane.pairSide;

  const { translate } = useSessionMessages();
  const active = pane.activeEntry;
  const opener = active?.openerTabId ? pane.entries.get(active.openerTabId) : undefined;
  const ownsFileToolbar = active?.kind === 'file-view' || active?.kind === 'chat-panel' && !!(active.state as { file?: unknown }).file;
  // Back: a page reached in place (Review → a file's diff) returns to the page before it; the first page returns to the
  // conversation it came from, except in the tools strip, which sits beside that conversation. File pages own this
  // action in their content toolbar. Others keep it in the pane's action group, never in the fixed-width grip slot.
  const index = active ? pane.navigationOf(active.tabId)?.index ?? 0 : 0;
  const toConversation = index === 0 && !!opener && pane.registry.has(opener.kind) && pane.registry.get(opener.kind).conversation;
  const back = active && !ownsFileToolbar && (index > 0 || (toConversation && !toolsOnly)) ? translate(toConversation ? 'tabs.backToConversation' : 'common.back') : null;
  const returnBack = back ? <Button size="icon-sm" variant="ghost" data-testid={toConversation ? 'tab-return-conversation' : 'tab-back'} aria-label={back} title={back} onClick={() => void pane.go(active!.tabId, -1)}><ChevronLeft className="size-3.5" /></Button> : null;
  // A page in full screen covers the whole workspace: its strip offers a worded way out, whichever page it is (file, App,
  // browser). The tab's own ⤡ and Esc do the same; this is the one a person reads. A narrow strip keeps only its icon (index.css).
  const fullscreen = !toolsOnly && (tabFullscreen.isOn(pane) || (!!side && tabFullscreen.isOn(side.pane)));
  const exitFullscreen = fullscreen
    ? <Button size="sm" variant="ghost" className="gap-1 text-xs" data-testid="tab-exit-fullscreen" aria-label={translate('tabs.restorePane')} title={translate('tabs.restorePane')} onClick={() => tabFullscreen.exit()}><Minimize2 className="size-3.5" /><span data-slot="tab-exit-fullscreen-label">{translate('tabs.restorePane')}</span></Button> : null;
  const resolvedTabs = pane.resolvedTabs;

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const order = useTabOrderPreview(pane, scrollContainerRef);
  const entries = [
    ...resolvedTabs.map((tab) => ({ tab: toolsOnly ? { ...tab, pairRole: undefined, isActive: selectedTabId ? tab.tabId === selectedTabId : tab.isActive } : tab, host: pane, paneId, focused: isFocusedPane })),
    ...(side?.pane.resolvedTabs.map((tab) => ({ tab, host: side.pane, paneId: side.paneId, focused: !isFocusedPane })) ?? []),
  ];
  const tabsById = new Map(entries.map((entry) => [entry.tab.tabId, entry]));
  const sideOrder = side ? [...side.pane.resolvedTabs].sort((a, b) => Number(b.isActive) - Number(a.isActive)).map((tab) => tab.tabId) : [];
  const combined = order.flatMap((id) => id === pane.resolvedActiveTabId ? [id, ...sideOrder] : [id]);
  const start = entries.find(({ tab }) => tab.pairRole === 'start')?.tab.tabId;
  const end = entries.find(({ tab }) => tab.pairRole === 'end')?.tab.tabId;
  // Pair identity can point at two hidden main-pane tabs while the old side is still displayed.
  const stripOrder = start && end ? combined.filter((id) => id !== end).flatMap((id) => id === start ? [id, end] : [id]) : combined;

  // 放不下了没有:滚动区尺寸变了、页签数变了才重算(ResizeObserver,❌ 定时量)。工具那条变窄时(它那页落定)
  // 选中的页签留在视野里;挂上时每条都先把它带进视野。
  const [overflowing, setOverflowing] = useState(false);
  const tabCount = entries.length;
  const motion = useRef<TabStripMotion>(null);
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const measure = () => {
      setOverflowing(isStripOverflowing(scroller));
      if (toolsOnly) motion.current?.revealActiveTab();
    };
    motion.current?.revealActiveTab();
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // A resize is measured in a task after the frame, ❌ in the observer: there an earlier observer of the same delivery (a
    // panel's frame) has just written styles, and reading the strip's scroll width laid the whole page out again for them,
    // in every frame of a fold. After the frame the layout is the one just drawn.
    let later = 0;
    const observer = new ResizeObserver(() => { later ||= window.setTimeout(() => { later = 0; measure(); }); });
    observer.observe(scroller);
    return () => { observer.disconnect(); window.clearTimeout(later); };
  }, [tabCount, toolsOnly]);

  // 竖着拨滚轮也横着走(VS Code 的贴条);原生 wheel 监听才能 preventDefault(React 的是 passive)。
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      const delta = wheelToHorizontal(event);
      if (delta === null || !isStripOverflowing(scroller)) return;
      event.preventDefault();
      scroller.scrollLeft += delta;
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, []);

  return (
    // Any click in the tab bar (select, close, pin, empty space) should return
    // DOM focus to the active content. Child handlers run first; the rAF in
    // focusActiveContent() defers the focus call until after they settle.
    // The inline rename input stops propagation, so it keeps focus while editing.
    // 「+」、「全部页签」与右端那组控制自己开菜单 / 浮层:这时把焦点拉回内容会当场把它们关掉 —— 对话成了
    // 页签之后(#7052)这一格的内容常常就是输入框,它一拿到焦点,刚弹出的菜单就收回去。
    <TabStripShell
      scrollerRef={scrollContainerRef}
      onClick={(event) => {
        if ((event.target as Element).closest('[data-tabstrip-trailing], [data-tabbar-actions], [aria-haspopup], [data-block-grip]')) return;
        pane.focusActiveContent();
      }}
      trailingSlot={tabTrailingSlot}
      dropZone={<PaneDropZone paneId={paneId} />}
      overflowSlot={
        overflowing && !toolsOnly ? (
          <TabOverflowMenu
            read={() => (scrollContainerRef.current ? readStripTabs(scrollContainerRef.current) : [])}
            onPick={(tabId) => tabsById.get(tabId)?.host.setActiveTab(tabId)}
          />
        ) : null
      }
      actionsSlot={returnBack || exitFullscreen ? <div data-tabbar-actions="" className="flex h-full shrink-0 items-center">{exitFullscreen}{returnBack}{actionsSlot}</div> : actionsSlot}
      reserveShellRestoreLane={reserveShellRestoreLane}
      leadingReservePx={leadingReservePx}
      frameStart={frameStart}
    >
      <TabStripMotion ref={motion} scroller={scrollContainerRef} order={stripOrder.join('\0')} activeTabId={selectedTabId ?? pane.activeTabId}>
      {leadingTabsSlot}
      {stripOrder.map((id) => {
        const entry = tabsById.get(id);
        if (!entry) return null;
        const { tab, host } = entry;
        const Item = host.registry.has(tab.kind) ? host.registry.get(tab.kind).TabBarItem : null;
        return <PaneValueProvider key={id} paneId={entry.paneId} pane={host} isFocusedPane={entry.focused}>
          {isUnavailableTabResource(tab.resource) || !Item ? <UnavailableTabBarItem tab={tab} host={host} /> : <Item tab={tab} host={host} ctx={host.ctx} />}
        </PaneValueProvider>;
      })}
      </TabStripMotion>
    </TabStripShell>
  );
});

/** 放不下时贴条右端那枚「全部页签」(照 VS Code 的 Show Opened Editors)。菜单打开时才读一次页签。 */
function TabOverflowMenu({ read, onPick }: { read: () => StripTabEntry[]; onPick: (tabId: string) => void }) {
  const { translate } = useSessionMessages();
  const [entries, setEntries] = useState<StripTabEntry[]>([]);
  const label = translate('tabs.allTabs');
  return (
    <div className="flex h-full shrink-0 items-center" data-tabstrip-overflow="">
      <DropdownMenu onOpenChange={(open) => open && setEntries(read())}>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={label} title={label} />}>
          <ChevronDown className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={`w-56 ${searchableMenuClassName}`}>
          <TabOverflowRows entries={entries} onPick={onPick} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function TabOverflowRows({ entries, onPick }: { entries: StripTabEntry[]; onPick: (tabId: string) => void }) {
  const { search, shown } = useMenuSearch(entries, (entry) => entry.label);
  return <>
    {search && <MenuSearch {...search} />}
    {shown.map((entry) => (
      <MenuItem key={entry.tabId} checked={entry.isActive} onClick={() => onPick(entry.tabId)}>{entry.label}</MenuItem>
    ))}
  </>;
}

/**
 * 页签条的**几何外壳** —— 顶栏那条 40px 带在工作区面板这一侧的实现。
 *
 * 单独抽出来,是因为这层盒子必须能被判据咬住:上一版几何写在 TabBar 的 JSX 里,而浏览器测试是把
 * <TabBarActionRow> 塞进一个自己搭的 `position:fixed; height:40px` 壳里量对齐 —— 产品这边把整条带
 * 加上 `pt-1.5`(Chrome 式页签)之后,拆分/最大化整体下沉 3px、和贴窗口的固定簇错开,那条测试照样全绿。
 *
 * 规矩:
 *  · **几何一律内联,❌ 不走 utility。** tokens.css 里那条 `*:not(.gugu-skin, …)
 *    { margin:0; padding:0 }` 没进任何 @layer,而无 layer 的声明压得过 `@layer utilities` ——
 *    于是所有 `p-*`/`m-*` 在那层壳外面被静默抹平(实测 `p-4` 算出来是 0)。产品跑在壳里所以看着没事,
 *    测试挂载点不在壳里,量到的就是另一套 CSS。几何内联,两边才是同一份。
 *  · 「页签坐在条底 + 顶上留呼吸」是**页签**的事,所以那点呼吸写在滚动区上,❌ 不写在带上:
 *    写在带上,带里所有东西(包括右端的动作组)一起下沉,而贴窗口的固定簇不会跟着动。
 *  · 活动页签用自己的底色和下方内容连成一体 —— 所以这里**不能**有 border-b:一条通到底的线会把
 *    页签和它装的内容切断,那正是改版前「像分段控件、不像页签」的根。
 *  · 左内缩 12px 不是随手取的:活动页签的左耳朵要往外探 9px(见 index.css .session-tab-ears),
 *    而滚动区是 overflow-x-auto 的裁剪盒 —— 小于 9px,首个页签的耳朵会被切掉。
 *  · 这条带的左端可能贴着另一层 chrome:一块的内层栏收起时,那一块正文左上角浮着那枚
 *    「展开内层栏」按钮(absolute 元素,**不占版面**)。所以那一块最左那条页签条要
 *    `reserveShellRestoreLane` —— ❌ 别所有分栏都留,中间那些左边是聊天栏或拖拽把手,留了就在版面中间开一道洞。
 */
const TAB_STRIP_LEADING_PX = 12;

/**
 * 页签条窄于这个宽度就挂 `data-strip-narrow`:右端那组控制先让位(编程模式换模型那颗只剩厂商图形,index.css)。
 * 600 = 那组控制全展开时约 300px(换模型 190 + 输出 / 分享 / 关闭这一块)+ 左缩 12 + 「+」32,再给页签留足一截 ——
 * 再窄,页签就会被挤到 0、整枚躲进「全部页签」(10-10 实测:三块并排一块 323px,任务名那枚看不见)。
 * (#7167 的模式按钮已随「通用 / 编程」切换删掉;门槛不回调,省得两块并排时页签那截又被挤。)
 * 按整条的宽度判,❌ 按页签剩下多少判:让位之后页签那截变宽,又会判成「放得下」翻回去,来回跳。
 */
export const TAB_STRIP_NARROW_PX = 600;

export function TabStripShell({
  scrollerRef,
  onClick,
  children,
  trailingSlot,
  dropZone,
  overflowSlot,
  actionsSlot,
  reserveShellRestoreLane,
  leadingReservePx = 0,
  frameStart = false,
  testId,
  restNarrow,
}: {
  /**
   * 这条页签条在轨道上跟着边走时,它落定后的宽度:窄不窄按它判,❌ 按移动中每一帧画出来的宽度判(否则半路越过门槛,
   * 右端那组控制在动画中途变样)。不在轨道上时不给,照常量整条。只给「窄不窄」:给宽度的话,拖动时每一格都是新值,整条重渲染。
   */
  restNarrow?: boolean;
  /** 左端还要让出多宽:单独成窗的那条页签条就是标题栏,mac 的红绿灯压在它左端。 */
  leadingReservePx?: number;
  /**
   * 这条是一块的第一条(@@@block-frame):最左那一点放这一块的 ⋮⋮(它的框给的,BlockFrame),摆在第一枚页签左边的留白里,
   * ❌ 不挤动页签 —— 那 12px 留白本来就在(首个页签的耳朵要它);那一块的内层栏收起、让位那枚钮时,它贴着让出来的那一截的右端。
   */
  frameStart?: boolean;
  /** 放不下时的「全部页签」菜单;在滚动区外面,不跟着滚。 */
  overflowSlot?: ReactNode;
  scrollerRef?: RefObject<HTMLDivElement | null>;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  /** 页签本身。❌ 只放页签:滚动区的**直接**子项就是宽度规矩的载体(见下)。 */
  children?: ReactNode;
  /** 「+」。包装由本组件出,❌ 别在调用点自己糊一个 —— 那样贴条的布局就没有一个能被判据咬住的地方。 */
  trailingSlot?: ReactNode;
  /** 「拖到这个面板」的落点,吃掉页签右边剩下的横向空间。 */
  dropZone?: ReactNode;
  actionsSlot?: ReactNode;
  /** 这条页签条是不是最左那条(左边再无聊天栏/分栏、直抵主内容区左缘)。 */
  reserveShellRestoreLane?: boolean;
  /** 取证用的名字。引擎那条不需要(它由 .session-tab-bar 定位),草稿那条要能与面板空态区分。 */
  testId?: string;
}) {
  // The strip's leading room. The restore lane's share comes and goes with its button (--shell-restore-lane-shown, written on this
  // strip, home-column.tsx @@@inner-fold-motion): through its block's column fold the first tab slides over, ❌ jumps.
  const base = Math.max(TAB_STRIP_LEADING_PX, leadingReservePx);
  const lane = reserveShellRestoreLane ? shellRestoreLane(readRendererPlatform()) : 0;
  const grip = useBlockFrameGrip();
  const leadingSlot = frameStart ? grip : null;
  const baseCss = base === TAB_STRIP_LEADING_PX ? `var(--tab-strip-edge, ${TAB_STRIP_LEADING_PX}px)` : `${base}px`;
  const leading = lane > base ? `(${baseCss} + (${lane}px - ${baseCss}) * var(--shell-restore-lane-shown, 1))` : baseCss;
  // 整条多宽:窄了挂标记,右端控制先让位(TAB_STRIP_NARROW_PX)。ResizeObserver,❌ 定时量。
  const barRef = useRef<HTMLDivElement>(null);
  // Taking the lane, the strip starts from the column's folded rest (1); a move under way rides over it. ❌ keep the `0` an
  // unfold's landing left on it while it was last a follower: its first tab sat under the expand button (owner 12-02).
  const follows = lane > base;
  useLayoutEffect(() => { if (follows) barRef.current?.style.setProperty('--shell-restore-lane-shown', '1'); }, [follows]);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    // The size the observer delivers, ❌ the box read again: an earlier observer in the same delivery may have written
    // styles (a panel's frame), and reading the box here laid the whole page out again for it.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow((entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width) < TAB_STRIP_NARROW_PX);
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={barRef}
      // 页签条的空白处拖窗口,三个平台、每种块都一样(项目块、对话块、App 块原先这里什么都没有);
      // 页签、按钮这些可交互的东西由 index.css 的 @@@4259 规则默认退订,照常能点。
      data-kbd-scope=""
      className={cn('session-tab-bar relative flex shrink-0 items-stretch justify-between bg-tab-strip [-webkit-app-region:drag]', follows && RESTORE_LANE_FOLLOWER)}
      data-testid={testId}
      data-strip-narrow={(restNarrow ?? narrow) ? '' : undefined}
      style={{
        height: `var(--tab-strip-height, ${WINDOW_CONTROL_BAR_HEIGHT_PX}px)`,
        // The plain edge is a variable (default 12px, the first tab's ears): a strip without ears (the tool card's) sets its own.
        // A split block's handle sits at the strip's start: the strip gives it its lane (--block-grip-lane, index.css).
        paddingInlineStart: `calc(${leading} + var(--block-grip-lane, 0px))`,
      }}
      onClick={onClick}
    >
      <div
        ref={scrollerRef}
        // 页签只占剩下的(基准 0):放不下时右端那一排(TabBarActionRow)才是让位的那个,❌ 两边按比例一起缩。
        className="flex h-full min-w-0 flex-1 basis-0 items-end overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-tabstrip-scroller=""
        style={{
          paddingBlockStart: `var(--tab-strip-inset-start, ${WINDOW_CONTROL_BAR_HEIGHT_PX - SESSION_TAB_HEIGHT_PX}px)`,
          paddingBlockEnd: 'var(--tab-strip-inset-end, 0px)',
        }}
      >
        {children}
        {trailingSlot ? (
          // 「+」紧跟最后一枚页签(spec session-page「+ 属于 tab strip」),圆形悬浮反馈与关闭钮同源;
          // 左边那点是它与页签之间的呼吸,不是组间距。它在**滚动区里**,所以跟着页签坐底 ——
          // 它属于 tab strip,不属于顶栏那一排图标。
          // 它不参与收缩(shrink-0):页签会为它让位,而不是反过来把它顶出去被裁掉。
          <div
            // 形状交给按钮组件自己(Button 的 icon-sm 默认就是 rounded-md 档),❌ 不在容器上用
            // [&_button]: 从外面改写 —— design.md 的 radius-capsule 只给 switch/avatar/status
            // dot,不给通用图标按钮(2026-09-22 去掉这条覆写)。
            className="flex h-full shrink-0 items-center"
            style={{ marginInlineStart: '4px' }}
            data-tabstrip-trailing=""
          >
            {trailingSlot}
          </div>
        ) : null}
        {dropZone}
      </div>
      {/* After the tabs (it is placed absolutely, so only the document order moves): Electron applies the window-drag regions
          in document order, and the capsule's layer over the whole strip inherits the strip's drag; drawn before it, the
          handle's and the toggle's no-drag holes would be filled again. */}
      {leadingSlot ? (
        <div
          className="absolute inset-y-0 flex items-center justify-center"
          style={{ insetInlineStart: lane > base ? `calc(${base - TAB_STRIP_LEADING_PX}px + ${lane - base}px * var(--shell-restore-lane-shown, 1))` : `${base - TAB_STRIP_LEADING_PX}px`, width: `${TAB_STRIP_LEADING_PX}px` }}
          data-tabstrip-leading=""
        >
          {leadingSlot}
        </div>
      ) : null}
      {overflowSlot}
      {actionsSlot}
    </div>
  );
}
