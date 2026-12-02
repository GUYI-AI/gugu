import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { readableTopic } from '@/lib/readableTopic';
import { useReplica } from '@/lib/replica';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSampleProject } from '@renderer/features/sample-project/use-sample-project';
import type { ScreenBlockContent } from '@renderer/app/screen-layout';
import { contentKey, screenLayout } from '@renderer/app/screen-layout';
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
import { innerSidebarChat } from './inner-sidebar-anchor';
import { homeRoomOfContent } from './inner-sidebar-scope';
import { FoldThisColumn, screenColumnFolded, setScreenColumnFolded } from './inner-sidebar-fold';
import { publishPanelToggle } from '@/lib/panelToggles';
import { publishInnerSidebarPresent } from '@/lib/innerSidebarBridge';
import { HomeColumnBody, innerSidebarShownFor } from './inner-sidebar';
import { InnerSidebarFoldButton } from './inner-sidebar-parts';

/**
 * @@@screen-home — one conversation list belongs to the screen's entry, outside the split message area.
 * Focus, block order and the number of message blocks never select or resize this column.
 */
/** The screen column's chosen width, shared across screens and clamped to the whole reading surface. */
const draggedWidth = observable.box<number | null>(null);
const chosenWidth = (): number => draggedWidth.get() ?? readPaneWidth(INNER_SIDEBAR_PANE);
function setColumnWidth(width: number, persist: boolean): void {
  const next = clampInnerSidebarWidth(width);
  if (persist) writePaneWidth(INNER_SIDEBAR_PANE, next);
  runInAction(() => draggedWidth.set(persist ? null : next));
}

const columnState = observable({ away: false, beside: false, present: false });
/** Only the top-left message strip reserves the screen's single restore button. */
export const screenColumnRestoreLane = (blockId: string | null | undefined): boolean =>
  !!blockId && blockId === screenLayout.order[0] && columnState.away;
export const screenColumnBeside = (blockId: string | null | undefined): boolean =>
  !!blockId && screenLayout.blocks.has(blockId) && columnState.beside;

/** The entry survives opening/closing its message block. Old screens without an entry use their first block. */
function entryContent(): ScreenBlockContent | undefined {
  const entry = screenLayout.currentEntry;
  const content = [...screenLayout.blocks.values()].find((block) => contentKey(block) === entry);
  if (content) return content;
  if (entry?.startsWith('chat:')) return { kind: 'chat', chatId: entry.slice(5) };
  if (entry?.startsWith('project:')) return { kind: 'project', projectId: entry.slice(8) };
  return screenLayout.blocks.get(screenLayout.order[0]);
}

const all = (root: Element | null | undefined, name: string) => [...(root?.getElementsByClassName(name) ?? [])] as HTMLElement[];
const moves = (from: number, to: number, content: number) => Math.abs(from - to) >= PANEL_LANDED_PX && content > 0;

/** The whole screen's width, measured (null until it is). */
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

/** One screen: [conversation list | split message area]. Each message block keeps its own frame and surface. */
export const ScreenHomeColumn = observer(function ScreenHomeColumn({ children }: { children: ReactNode }) {
  const content = entryContent();
  const { translate } = useSessionMessages();
  const summaries = useChatSummaries();
  // An unjoined topic finds its group through this read (chatViewOf): draw again when it lands.
  const chatId = content?.kind === 'chat' || content?.kind === 'chat-app' ? content.chatId : null;
  useReplica(readableTopic, chatId && !summaries.has(chatId) ? [chatId] : null);
  const sample = useSampleProject();
  const found = content?.kind === 'sample-project' ? 'sample' : homeRoomOfContent(content, summaries, (id) => readableTopic.peekValue(id)?.source_chat_id ?? null);
  const home = found === 'sample' && !sample.shown ? null : found;
  const hostRef = useRef<HTMLDivElement>(null);
  const hostWidth = useWidth(hostRef);
  const width = innerSidebarShownWidth(chosenWidth(), hostWidth);
  const crowded = hostWidth !== null && hostWidth - width < INNER_SIDEBAR_BODY_MIN_PX;
  const [openedCrowded, setOpenedCrowded] = useState(false);
  useEffect(() => { if (!crowded) setOpenedCrowded(false); }, [crowded]);
  const folded = screenColumnFolded();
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
    runInAction(() => { columnState.away = away; columnState.present = home !== null; });
    return () => runInAction(() => { columnState.away = columnState.beside = columnState.present = false; });
  }, [away, home === null]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const contentCell = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    track.attachFill(element);
  }, [track]);
  const followers = () => {
    const blockId = screenLayout.order[0];
    const page = [...document.querySelectorAll<HTMLElement>('[data-screen-page]')].find((element) => element.dataset.screenPage === blockId);
    return [...new Set([contentRef.current, page].flatMap((root) => all(root, RESTORE_LANE_FOLLOWER)))];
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
  // A strip takes the lane a render after the move starts (it reads screenColumnRestoreLane, as this does): the followers' rider is
  // registered again then, and joins the move under way.
  const lane = columnState.away;
  const firstBlock = screenLayout.order[0];
  useLayoutEffect(() => track.ride('inner', (from, to, content) => !moves(from, to, content) ? [] : followers().map((follower) =>
    follower.animate(innerFoldFrames(from, to, content, '--shell-restore-lane-shown', (open) => innerFoldOpacity(1 - open)), MOVE))),
  [track, firstBlock, lane]);
  // Where the column goes (PanelTrack): a fold or an unfold moves on the spring; a width, a crowded screen, a mount jump.
  // After the move starts and when it lands, the content keeps `data-inner-column` while any of the column is drawn (its left
  // corners go at the start of an unfold and come back when a fold has landed), and the followers rest where they are.
  useLayoutEffect(() => {
    const rest = () => {
      const beside = homeKey !== null && (shown || track.moving);
      contentRef.current?.toggleAttribute('data-inner-column', beside);
      runInAction(() => { columnState.beside = beside; });
      for (const follower of followers()) follower.style.setProperty('--shell-restore-lane-shown', shown ? '0' : '1');
    };
    track.measure(hostWidth ?? 0);
    const target = { inner: { size: shown ? width : 0, content: width } };
    if (placed.current !== null && placed.current !== shown) track.to(target);
    else track.jump(target);
    placed.current = shown;
    rest();
    return track.onLanded(rest);
  }, [track, shown, width, hostWidth, homeKey, firstBlock]);
  const focusedContent = screenLayout.focusedBlockId ? screenLayout.blocks.get(screenLayout.focusedBlockId) : undefined;
  const edges = `--edge-${useId().replace(/[^\w-]/g, '')}`;
  // Search scope and list highlight stay with the screen's entry, including while its column is folded.
  const focused = isScreenView(appState.navigation.pageViewId);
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
  const expand = () => (folded ? setScreenColumnFolded(false) : setOpenedCrowded(true));
  const fold = useCallback(() => setScreenColumnFolded(true), []);
  return (
    <div ref={hostRef} className="relative flex min-h-0 min-w-0 flex-1" data-screen-home={homeKey ?? undefined}>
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
            <HomeColumnBody home={home} place="screen" active={home !== 'sample' && (focusedContent?.kind === 'project' || (focusedContent?.kind === 'chat' && focusedContent.chatId === home.chatId))} />
          </FoldThisColumn.Provider>
        </PanelSlot>
      ) : null}
      <div ref={contentCell} className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-screen-content="">
        {children}
        {away ? <ShellRestoreLane><InnerSidebarFoldButton open={false} onClick={expand} /></ShellRestoreLane> : null}
      </div>
      {/* The content's tab strip lies over the handle's right half: the guard after it makes that half resize, ❌ drag the window.
          It comes and goes in a box that stays, like a slot's edge: ❌ flip the content cell's :last-child on a fold. */}
      <div className="contents">{shown ? <PanelResizeDragGuard anchor={`${edges}-inner`} /> : null}</div>
    </div>
  );
});

/** The View menu and shortcut act on the screen's one column, regardless of the focused message block. */
export function useHomeColumnSwitch(onScreen: boolean): void {
  const { translate } = useSessionMessages();
  const folded = screenColumnFolded();
  const present = columnState.present;
  const label = translate(folded ? 'sidebar.expandInner' : 'sidebar.collapseInner');
  useLayoutEffect(() => publishPanelToggle('column:inner', {
    open: !folded, label, toggle: () => { if (present && onScreen) setScreenColumnFolded(!folded); },
  }), [present, onScreen, folded, label]);
  useEffect(() => {
    publishInnerSidebarPresent(true);
    return () => publishInnerSidebarPresent(false);
  }, []);
  useEffect(() => {
    if (!onScreen) runInAction(() => innerSidebarChat.set(null));
  }, [onScreen]);
}
