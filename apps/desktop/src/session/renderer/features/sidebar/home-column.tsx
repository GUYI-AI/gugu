import { comparer, observable, reaction, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { readableTopic } from '@/lib/readableTopic';
import { useReplica } from '@/lib/replica';
import { useChatSummaries, type ChatSummary } from '@/lib/chatSummariesBridge';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { useSampleProject } from '@renderer/features/sample-project/use-sample-project';
import type { ScreenBlockContent } from '@renderer/app/screen-layout';
import { screenLayout } from '@renderer/app/screen-layout';
import { auxWindows, placeWindowId, windowPlace } from '@renderer/app/aux-windows';
import { isScreenView } from '@renderer/app/screen-views';
import { appState } from '@renderer/lib/stores/app-state';
import { readPaneWidth, writePaneWidth } from '@/lib/paneWidth';
import {
  clampInnerSidebarWidth,
  INNER_SIDEBAR_BODY_MIN_PX,
  INNER_SIDEBAR_MIN_WIDTH_PX,
  INNER_SIDEBAR_PANE,
  innerSidebarMaxWidth,
  innerSidebarShownWidth,
  useInnerColumnTrack,
} from '@renderer/lib/layout/layout-provider';
import { PanelSlot } from '@renderer/lib/layout/panel-slot';
import { MOVE, PANEL_LANDED_PX } from '@renderer/lib/layout/panel-track';
import { INNER_FOLD_FADES, INNER_FOLD_LINE, innerFoldFrames, innerFoldOpacity } from '@renderer/lib/layout/inner-fold-paint';
import { PanelResizeDragGuard, PanelResizeHandle } from '@renderer/lib/layout/panel-resize-handle';
import { RESTORE_LANE_FOLLOWER, ShellRestoreLane } from '@renderer/lib/components/titlebar/shell-restore-lane';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { viewAnchor, innerSidebarChat, type InnerSidebarRoomAnchor } from './inner-sidebar-anchor';
import { chatViewOf, homeRoomOfSession } from './inner-sidebar-scope';
import { blockColumnFolded, ColumnPlace, FoldThisColumn, forgetGoneBlockFolds, setBlockColumnFolded, startBlockColumn, type BlockFoldShape } from './inner-sidebar-fold';
import { publishPanelToggle } from '@/lib/panelToggles';
import { publishInnerSidebarPresent } from '@/lib/innerSidebarBridge';
import { HomeColumnBody, innerSidebarShownFor } from './inner-sidebar';
import { InnerSidebarFoldButton } from './inner-sidebar-parts';

/**
 * @@@block-home — every block of the screen has a home: the group (or project) it lives in, and its inner column is that
 * home's column, drawn inside the block, left of its content. Focus is not an input: pressing in another block moves nothing.
 *  · a group / a project's group → itself; a topic → its source line; an App of a chat → that chat's home;
 *  · a project → its project group; a task (agent) → the group it lives in (homeRoomOfSession, the same rule that lists it there);
 *  · the sample project → the sample's column; a person's DM, an App → none.
 */
type BlockHome = InnerSidebarRoomAnchor | 'sample' | null;

function blockHome(content: ScreenBlockContent | undefined, summaries: ReadonlyMap<string, ChatSummary>): BlockHome {
  switch (content?.kind) {
    case 'chat':
    case 'chat-app':
      return viewAnchor(chatViewOf(content.chatId, summaries, (id) => readableTopic.peekValue(id)?.source_chat_id ?? null));
    case 'project':
      return viewAnchor({ kind: 'project', chatId: accountProjectsStore.projectOfLocal(content.projectId)?.chatId });
    case 'session':
      return homeRoomOfSession(content.sessionId, summaries);
    case 'sample-project':
      return 'sample';
    default:
      return null;
  }
}

/**
 * The column's chosen width: the stored one (dragging any block's column edge sets it for all, as the one column did), or the
 * width a drag is at; clamped per block. Letting go stores it and the drag's value goes.
 */
const draggedWidth = observable.box<number | null>(null);
const chosenWidth = (): number => draggedWidth.get() ?? readPaneWidth(INNER_SIDEBAR_PANE);
function setColumnWidth(width: number, persist: boolean): void {
  const next = clampInnerSidebarWidth(width);
  if (persist) writePaneWidth(INNER_SIDEBAR_PANE, next);
  runInAction(() => draggedWidth.set(persist ? null : next));
}

/** Blocks whose column is folded away right now (folded or crowded out): their content's first strip leaves the expand button its lane. */
const awayBlocks = observable.set<string>();
/** Blocks whose column is drawn: the content beside it gives up its left corners to it (desktop-shell.css @@@inner-on-card). */
const besideBlocks = observable.set<string>();
/** Blocks that draw a column, and what they show as it folds (@@@block-fold): the workspace switch acts on the focused one. */
const columnShapes = observable.map<string, BlockFoldShape>();
export const homeColumnAway = (blockId: string | null | undefined): boolean => !!blockId && awayBlocks.has(blockId);
export const homeColumnBeside = (blockId: string | null | undefined): boolean => !!blockId && besideBlocks.has(blockId);

const all = (root: Element | null | undefined, name: string) => [...(root?.getElementsByClassName(name) ?? [])] as HTMLElement[];
const moves = (from: number, to: number, content: number) => Math.abs(from - to) >= PANEL_LANDED_PX && content > 0;

/** The block's width, measured (null until it is). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 0 = not laid out (a hidden screen): not measured, ❌ crowded.
    const measure = () => setWidth(element.clientWidth || null);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * A block with its home's column: [column | content]. A task page is placed in the content cell (screen-frame, @@@placed-surface),
 * so a task sits beside its column like a chat does.
 * Folding is this block's, for what it shows (@@@block-fold): a topic starts folded, any other home as the last one was
 * left; from then on only this block changes it. A block too narrow
 * for column and content folds its own column away without touching that, and its expand button opens it here until the
 * block is wide again.
 */
export const BlockHomeColumn = observer(function BlockHomeColumn({
  blockId,
  content,
  children,
}: {
  /** The block's id, or a window's place (@@@window-home). */
  blockId: string;
  content: ScreenBlockContent | undefined;
  children: ReactNode;
}) {
  const { translate } = useSessionMessages();
  const summaries = useChatSummaries();
  // An unjoined topic finds its group through this read (chatViewOf): draw again when it lands.
  const chatId = content?.kind === 'chat' || content?.kind === 'chat-app' ? content.chatId : null;
  useReplica(readableTopic, chatId && !summaries.has(chatId) ? [chatId] : null);
  const sample = useSampleProject();
  const found = blockHome(content, summaries);
  const home = found === 'sample' && !sample.shown ? null : found;
  const hostRef = useRef<HTMLDivElement>(null);
  const hostWidth = useWidth(hostRef);
  const width = innerSidebarShownWidth(chosenWidth(), hostWidth);
  const crowded = hostWidth !== null && hostWidth - width < INNER_SIDEBAR_BODY_MIN_PX;
  const [openedCrowded, setOpenedCrowded] = useState(false);
  useEffect(() => { if (!crowded) setOpenedCrowded(false); }, [crowded]);
  // A topic (or a topic's App) is drawn beside its group's column; everything else beside its own home's.
  const shape: BlockFoldShape = home !== null && home !== 'sample' && chatId !== null && chatId !== home.chatId ? 'topic' : 'home';
  const folded = blockColumnFolded(blockId, shape);
  const shown = home !== null && !folded && (!crowded || openedCrowded);
  const homeKey = home === 'sample' ? 'sample' : home?.chatId ?? null;
  const track = useInnerColumnTrack();
  const placed = useRef<boolean | null>(null);
  // Whether the column is on its way open or folded (a move under way on its track).
  const [moving, setMoving] = useState(false);
  // Landing draws again even when no move was seen (reduced motion, nothing to move on screen: `to` places at once), so
  // `away` reads where the column was placed, ❌ the place it had before.
  const [, landed] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const off = [
      track.ride('inner', (from, to) => (setMoving(Math.abs(from - to) > PANEL_LANDED_PX), [])),
      track.onLanded(() => { setMoving(false); landed(); }),
    ];
    return () => off.forEach((stop) => stop());
  }, [track]);
  // The expand button stays through the whole move, folding or unfolding: it fades in over a fold's second half and out over
  // an unfold's first. ❌ `moving` alone: it comes a render after the move starts, so an unfold's first render has neither,
  // and the button unmounting there would come back as a new one the move's riders never had.
  const away = home !== null && (!shown || moving || placed.current === false);
  useLayoutEffect(() => {
    runInAction(() => { if (away) awayBlocks.add(blockId); else awayBlocks.delete(blockId); });
    return () => runInAction(() => { awayBlocks.delete(blockId); besideBlocks.delete(blockId); });
  }, [blockId, away]);
  useLayoutEffect(() => {
    if (home === null) return;
    startBlockColumn(blockId, shape);
    runInAction(() => columnShapes.set(blockId, shape));
    return () => runInAction(() => { if (columnShapes.get(blockId) === shape) columnShapes.delete(blockId); });
  }, [blockId, shape, home === null]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const contentCell = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    track.attachFill(element);
  }, [track]);
  const followers = () => {
    const doc = hostRef.current?.ownerDocument ?? document;
    const page = [...doc.querySelectorAll<HTMLElement>('[data-screen-page]')].find((element) => element.dataset.screenPage === blockId);
    return [contentRef.current, page].flatMap((root) => all(root, RESTORE_LANE_FOLLOWER));
  };
  // @@@inner-fold-motion (owner 11-26) — what goes with the column's move, as animations riding it on these elements only
  // (❌ an inherited variable: each frame would restyle everything under it): in the column (inner-fold-paint.ts) the line's
  // `right` and the fading blocks' `opacity`; the expand button and the strips that leave it room get
  // `--shell-restore-lane-shown` (in over a fold's second half, out over an unfold's first).
  useLayoutEffect(() => {
    const column = () => hostRef.current?.querySelector(':scope > [data-panel-slot="inner"]');
    return track.ride('inner', (from, to, content) => !moves(from, to, content) ? [] : [
      ...all(column(), INNER_FOLD_LINE)
        .map((line) => line.animate({ right: [`${content - from}px`, `${content - to}px`] }, MOVE)),
      ...all(column(), INNER_FOLD_FADES)
        .map((block) => block.animate(innerFoldFrames(from, to, content, 'opacity', innerFoldOpacity), MOVE)),
    ]);
  }, [track]);
  // A strip takes the lane a render after the move starts (it reads homeColumnAway, as this does): the followers' rider is
  // registered again then, and joins the move under way.
  const lane = homeColumnAway(blockId);
  useLayoutEffect(() => track.ride('inner', (from, to, content) => !moves(from, to, content) ? [] : followers().map((follower) =>
    follower.animate(innerFoldFrames(from, to, content, '--shell-restore-lane-shown', (open) => innerFoldOpacity(1 - open)), MOVE))),
  [track, blockId, lane]);
  // Where the column goes (PanelTrack): a fold or an unfold moves on the spring; a width, a crowded block, a mount jump.
  // After the move starts and when it lands, the content keeps `data-inner-column` while any of the column is drawn (its left
  // corners go at the start of an unfold and come back when a fold has landed), and the followers rest where they are.
  useLayoutEffect(() => {
    const rest = () => {
      const beside = homeKey !== null && (shown || track.moving);
      contentRef.current?.toggleAttribute('data-inner-column', beside);
      runInAction(() => { if (beside) besideBlocks.add(blockId); else besideBlocks.delete(blockId); });
      for (const follower of followers()) follower.style.setProperty('--shell-restore-lane-shown', shown ? '0' : '1');
    };
    track.measure(hostWidth ?? 0);
    const target = { inner: { size: shown ? width : 0, content: width } };
    if (placed.current !== null && placed.current !== shown) track.to(target);
    else track.jump(target);
    placed.current = shown;
    rest();
    return track.onLanded(rest);
  }, [track, shown, width, hostWidth, homeKey, blockId]);
  const edges = `--edge-${useId().replace(/[^\w-]/g, '')}`;
  // The list's highlight and its search scope follow the focused block's home (colour only, @@@block-home): the focused
  // window's, while one of them has the focus.
  const windowId = placeWindowId(blockId);
  const focused = windowId
    ? auxWindows.focusedWindowId === windowId
    : auxWindows.focusedWindowId === null && screenLayout.focusedBlockId === blockId && isScreenView(appState.navigation.pageViewId);
  const room = home === 'sample' ? null : home;
  useEffect(() => {
    if (focused) runInAction(() => innerSidebarChat.set(room));
  }, [focused, room?.kind, room?.chatId]);
  useEffect(() => {
    if (!shown) return;
    runInAction(() => innerSidebarShownFor.set(homeKey));
    return () => runInAction(() => { if (innerSidebarShownFor.get() === homeKey) innerSidebarShownFor.set(null); });
  }, [shown, homeKey]);
  const resized = useRef(false);
  const expand = () => (folded ? setBlockColumnFolded(blockId, shape, false) : setOpenedCrowded(true));
  const fold = useCallback(() => setBlockColumnFolded(blockId, shape, true), [blockId, shape]);
  return (
    <div ref={hostRef} className="relative flex min-h-0 min-w-0 flex-1" data-block-home={homeKey ?? undefined}>
      {home ? (
        <PanelSlot track={track} id="inner" edge={shown ? (
          <PanelResizeHandle
            ariaLabel={translate('session.resizeInnerSidebar')}
            anchor={`${edges}-inner`}
            getSize={() => width}
            minSize={INNER_SIDEBAR_MIN_WIDTH_PX}
            maxSize={() => innerSidebarMaxWidth(hostWidth)}
            onSize={(size) => {
              if (size === width) return;
              resized.current = true;
              setColumnWidth(size, false);
            }}
            onSizeCommit={(size) => {
              if (!resized.current) return;
              resized.current = false;
              setColumnWidth(size, true);
            }}
          />
        ) : null}>
          <FoldThisColumn.Provider value={fold}>
            <ColumnPlace.Provider value={blockId}>
              <HomeColumnBody home={home} place={blockId} active={home !== 'sample' && (content?.kind === 'project' || (content?.kind === 'chat' && content.chatId === home.chatId))} />
            </ColumnPlace.Provider>
          </FoldThisColumn.Provider>
        </PanelSlot>
      ) : null}
      <div ref={contentCell} className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-block-content="">
        {children}
        {away ? <ShellRestoreLane><InnerSidebarFoldButton open={false} onClick={expand} /></ShellRestoreLane> : null}
      </div>
      {/* The content's tab strip lies over the handle's right half: the guard after it makes that half resize, ❌ drag the window.
          It comes and goes in a box that stays, like a slot's edge: ❌ flip the content cell's :last-child on a fold. */}
      <div className="contents">{shown ? <PanelResizeDragGuard anchor={`${edges}-inner`} /> : null}</div>
    </div>
  );
});

/**
 * The workspace's switch for the focused block's column (@@@panel-toggles: the View menu, the shortcut; @@@block-fold), and
 * the mark the shell reads to drop a group head's topics button (the column has it). A focused block with no column (a DM,
 * an App) has nothing to fold. Off the screen views the list highlights no home.
 */
export function useHomeColumnSwitch(onScreen: boolean): void {
  const { translate } = useSessionMessages();
  const focused = screenLayout.focusedBlockId;
  const shape = focused ? columnShapes.get(focused) : undefined;
  const folded = !!focused && !!shape && blockColumnFolded(focused, shape);
  const label = translate(folded ? 'sidebar.expandInner' : 'sidebar.collapseInner');
  useLayoutEffect(() => publishPanelToggle('column:inner', {
    open: !folded, label, toggle: () => { if (focused && shape) setBlockColumnFolded(focused, shape, !folded); },
  }), [focused, shape, folded, label]);
  useEffect(() => {
    publishInnerSidebarPresent(true);
    return () => publishInnerSidebarPresent(false);
  }, []);
  // A block that leaves every screen takes its folds with it: a restart reuses `block-N` for a new block.
  useEffect(() => reaction(
    () => [
      ...screenLayout.blocks.keys(),
      ...screenLayout.parked.flatMap((group) => Object.keys(group.blocks)),
      ...[...auxWindows.windows.keys()].map(windowPlace),
    ].sort(),
    forgetGoneBlockFolds,
    { equals: comparer.structural },
  ), []);
  useEffect(() => {
    if (!onScreen) runInAction(() => innerSidebarChat.set(null));
  }, [onScreen]);
}
