import { sidebarTrafficLightPosition } from '@shared/window-chrome-native';
import { useMotionValue, useMotionValueEvent, type MotionValue } from 'framer-motion';
import { flushSync } from 'react-dom';
import { clampPaneWidth, definePaneWidth, readPaneWidth, writePaneWidth } from '@/lib/paneWidth';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { clamp01, PANEL_LANDED_PX, PanelTrack, type SlotTarget } from './panel-track';
import { PANEL_SNAP_RATIO } from './panel-resize-handle';
import { setSidebarFold, sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';

/**
 * 侧栏宽度的边界与默认值。max 取 Codex 同款 520。
 * @@@min-holds-the-foot - min is the foot's row at its fullest (sidebar-one-list-chrome), so no width lays its controls
 * over one another: 12 + my avatar's button 44 + the organization's entry 28 + the update button 28 + 已安排 and
 * 会话历史 60 + the bell 32 less the 6 it stands into the padding + four gaps of 4 + 12 = 226. ❌ Narrower: my avatar's button gives way below its
 * face and the face covers the entry. A control added to the row is added here (sidebar-foot-row.test).
 */
export const SIDEBAR_MIN_WIDTH_PX = 226;
export const SIDEBAR_MAX_WIDTH_PX = 520;
const SIDEBAR_MAX_SHARE = 0.4;

/** A saved width from a wider window has the same bounds as a drag here. */
export function sidebarMaxWidth(workspaceWidth: number): number {
  if (workspaceWidth <= 0) return SIDEBAR_MAX_WIDTH_PX;
  return Math.max(SIDEBAR_MIN_WIDTH_PX, Math.min(SIDEBAR_MAX_WIDTH_PX, workspaceWidth * SIDEBAR_MAX_SHARE));
}

// 第 16 版稿:零级栏展开 236 宽(一级侧边栏另有自己的默认宽)。
export const SIDEBAR_DEFAULT_WIDTH_PX = 236;

const SIDEBAR_PANE = definePaneWidth({ id: 'gugu.taskpage.sidebarWidth', initial: SIDEBAR_DEFAULT_WIDTH_PX, min: SIDEBAR_MIN_WIDTH_PX, max: SIDEBAR_MAX_WIDTH_PX });

export const clampSidebarWidth = (width: number): number => clampPaneWidth(SIDEBAR_PANE, width);

/**
 * GUYI-AI/gugu#2642 内层栏(打开一个群 / 项目时列表与正文之间那一列)的宽:拖它右边缘调。范围暂与左边列表同档,
 * 默认就是它一直以来写死的那个宽 —— 没拖过的人看到的与从前一样。宽度存自己的键,与列表各管各的。
 */
export const INNER_SIDEBAR_MIN_WIDTH_PX = 200;
export const INNER_SIDEBAR_MAX_WIDTH_PX = 520;
// 第 16 版稿:一级侧边栏 220 宽(比零级栏窄)。
export const INNER_SIDEBAR_DEFAULT_WIDTH_PX = 220;
/** 内层栏最多占这张卡片(内层栏 + 正文)宽的这个比例 —— 与列表占会话页的比例同一个口径,正文至少留六成。 */
export const INNER_SIDEBAR_MAX_SHARE = SIDEBAR_MAX_SHARE;
export const INNER_SIDEBAR_WIDTH_STORAGE_KEY = 'gugu.taskpage.innerSidebarWidth';
/** 整屏内层栏旁边的消息区少于这个宽时,这一列暂时收起(home-column)。 */
export const INNER_SIDEBAR_BODY_MIN_PX = 480;
export const INNER_SIDEBAR_PANE = definePaneWidth({ id: INNER_SIDEBAR_WIDTH_STORAGE_KEY, initial: INNER_SIDEBAR_DEFAULT_WIDTH_PX, min: INNER_SIDEBAR_MIN_WIDTH_PX, max: INNER_SIDEBAR_MAX_WIDTH_PX });

export const clampInnerSidebarWidth = (width: number): number => clampPaneWidth(INNER_SIDEBAR_PANE, width);

/**
 * 内层栏此刻最宽能到哪:它那一块宽的 INNER_SIDEBAR_MAX_SHARE,不过硬上限;`null` = 还没量到,只有硬上限。
 * 默认宽永远放得下(❌ 低于它):窗口再窄,这一列也不比从前更窄 —— 只有拖宽的那一截要给正文让路。
 */
export function innerSidebarMaxWidth(cardWidth: number | null): number {
  if (cardWidth == null) return INNER_SIDEBAR_MAX_WIDTH_PX;
  return Math.max(INNER_SIDEBAR_DEFAULT_WIDTH_PX, Math.min(INNER_SIDEBAR_MAX_WIDTH_PX, cardWidth * INNER_SIDEBAR_MAX_SHARE));
}

/**
 * 内层栏画出来的宽:用户选定的宽,夹进此刻放得下的范围。窗口变窄、列表拖宽时它跟着让(正文 ❌ 被挤没);
 * 选定的宽照旧存着,地方回来了它就回来。
 */
export function innerSidebarShownWidth(width: number, cardWidth: number | null): number {
  return Math.max(INNER_SIDEBAR_MIN_WIDTH_PX, Math.min(innerSidebarMaxWidth(cardWidth), width));
}

/**
 * #2548 the list collapses to a rail of its avatars, this wide: the list's gutter (8) + a row's 52px square (its padding 6
 * around the 40px avatar, 界面减法 #53) + 8, so every avatar sits on its middle (x = 34) without moving. The rail is always there, so the
 * list never goes away and there is no hover preview of it.
 */
export const SIDEBAR_RAIL_PX = 68;

/** 侧栏占位宽:收起宽 + 进度 × (宽 − 收起宽);#2548 收起宽就是那一列头像。 */
export function sidebarOccupiedWidth(progress: number, width: number, rail: number): number {
  return rail + clamp01(progress) * (width - rail);
}

/**
 * #2548 收起成一列头像时,侧栏里文字(名字、预览、时间、搜索、分区头)的不透明度,由开合的同一条进度推出:
 * 只在进度的后一半里有字 —— 收起时字在前一半淡出,展开时在后一半淡入(一个式子两个方向都对)。
 */
export function sidebarRailTextOpacity(progress: number): number {
  return clamp01(2 * progress - 1);
}

/**
 * The rows are laid out as the rail only while the list's content is the rail's width (a collapse has landed, an expand
 * not started): one restyle at a move's end, ❌ mid-spring. The names are invisible then (sidebarRailTextOpacity).
 */
export function sidebarRailLayout(contentWidth: number): boolean {
  return contentWidth - SIDEBAR_RAIL_PX < PANEL_LANDED_PX;
}

/**
 * #2548 dragging the edge of a sidebar that collapses to a rail: the sidebar follows the pointer, no threshold mid-drag.
 * At or above the minimum width it is a resize (progress 1). Below it the width rests at the minimum and the progress
 * carries the rest, so the occupied width is still where the pointer is, and the text fades with it as in a click
 * collapse. Continuous at the minimum (progress 1 on both sides).
 */
export function sidebarEdgeDrag(
  rawWidth: number,
  bounds: { rail: number; min: number; max: number }
): { width: number; progress: number } {
  const { rail, min, max } = bounds;
  if (rawWidth >= min) return { width: Math.max(min, Math.min(max, rawWidth)), progress: 1 };
  return { width: min, progress: min > rail ? clamp01((rawWidth - rail) / (min - rail)) : 0 };
}

/** Letting go snaps to the nearer state: expanded from half the way between the rail and the minimum width up. */
export function sidebarEdgeSnapsOpen(progress: number): boolean {
  return progress >= PANEL_SNAP_RATIO;
}

/** The list's open/close progress (0 = the rail, 1 = its width) for where its edge is drawn. */
function listProgress(drawn: number, width: number): number {
  return width > SIDEBAR_RAIL_PX ? clamp01((drawn - SIDEBAR_RAIL_PX) / (width - SIDEBAR_RAIL_PX)) : 1;
}

export interface WorkspaceLayoutContextValue {
  isLeftOpen: boolean;
  /** 用户选定的侧栏宽(px)。收起动画期间它**不变** —— 变的是下面那个。 */
  leftWidth: MotionValue<number>;
  /** 开合进度 0→1(0 = 一列头像),由列表画出来的边推出。 */
  leftProgress: MotionValue<number>;
  /** #2548 the rows are laid out as the rail: the list's content is the rail's width (it lands there at the end of a collapse, leaves it at the start of an expand). */
  leftRailLayout: MotionValue<boolean>;
  /** The session page's row: the list, the page (panel-track.ts). WorkspaceLayout draws it. */
  track: PanelTrack;
  /** 会话页根元素。 */
  workspaceRootRef: RefObject<HTMLDivElement | null>;
  /** The row's width as WorkspaceLayout measures it: the track gives the page the rest, and tells it where it will rest. */
  setWorkspaceWidth: (width: number) => void;
  /** A place without the list (App, Library): the list takes no room, ❌ motion either way. */
  setLeftWidth: (width: number, options?: { persist?: boolean }) => void;
  setCollapsed: (side: 'left', collapsed: boolean) => void;
  toggleLeft: () => void;
  /**
   * #2548 rail only: the edge is being dragged; `rawWidth` is where the pointer puts it (unclamped), `maxWidth` the
   * page's cap. The sidebar follows (sidebarEdgeDrag); open / collapsed does not change until the release.
   */
  dragLeftEdge: (rawWidth: number, maxWidth: number) => void;
  /** #2548 rail only: let go of the edge. Snaps to the nearer state (sidebarEdgeSnapsOpen) with the fold's spring. */
  releaseLeftEdge: () => void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | undefined>(undefined);

/**
 * 会话页外层布局(列表 ↔ 正文)的状态:只推导每一格**该在哪**,怎么动过去归 PanelTrack。
 * 动:列表开合、拖边松手后的吸附。跳:首帧、拖动中、换到不带列表的页。内层栏在每一块自己里面(home-column)。
 *
 * #3904 那条「窄宽度自动折叠」owner 2026-09-05 推翻过(「新会话创建之后左侧栏就折叠,这个不好,别折叠啊」):
 * 侧栏折不折只由用户说了算,别再以任何形式加回来。
 */
export function useWorkspaceLayoutService(): WorkspaceLayoutContextValue {
  // Expanded until the user folds it (#2548 「默认展开」); the fold is stored with the sidebar's snapshot (sidebar-folds) and
  // the width under SIDEBAR_PANE, so a restart comes back as it was left.
  const [isLeftOpen, setIsLeftOpen] = useState(() => !sidebarFolds.has('left'));
  const workspaceRootRef = useRef<HTMLDivElement | null>(null);

  const leftWidth = useMotionValue(readPaneWidth(SIDEBAR_PANE));
  /** What the targets are derived from (read model inputs); refs, so a drag frame re-renders nothing. */
  const state = useRef({ open: isLeftOpen });

  const rootWidth = useRef(0);
  const shownLeftWidth = () => Math.min(leftWidth.get(), sidebarMaxWidth(rootWidth.current));
  const listTarget = (): SlotTarget => {
    const { open } = state.current;
    const width = shownLeftWidth();
    return open ? { size: width, content: width } : { size: SIDEBAR_RAIL_PX, content: SIDEBAR_RAIL_PX };
  };
  const targets = () => ({ list: listTarget() });

  const [track] = useState(() => new PanelTrack([{ id: 'list', at: listTarget() }]));
  const leftProgress = useMotionValue(listProgress(track.drawn('list'), shownLeftWidth()));
  useLayoutEffect(() => {
    if (document.documentElement.dataset.platform !== 'mac') return;
    const send = window.desktopWindow?.setSidebarProgress;
    if (!send) return;
    let frame: number | undefined;
    let sent: ReturnType<typeof sidebarTrafficLightPosition> | undefined;
    const sync = () => {
      frame = undefined;
      const progress = leftProgress.get();
      const position = sidebarTrafficLightPosition(progress);
      if (sent?.x === position.x && sent?.y === position.y) return;
      sent = position;
      send(progress);
    };
    sync();
    const unsubscribe = leftProgress.on('change', () => {
      frame ??= requestAnimationFrame(sync);
    });
    return () => {
      unsubscribe();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [leftProgress]);
  const leftRailLayout = useMotionValue(sidebarRailLayout(track.content('list')));
  // @@@rail-follow - the one per-frame relay left: the sidebar's rail fade (useSidebarProgressFollow) writes each
  // element's own opacity, padding and mask from the list's progress, as the slots resize and when the track lands.
  // It can later ride the list's move instead: each curve as keyframes on the move's clock, as innerFoldFrames does
  // for the inner column.
  const [read] = useState(() => () => {
    // first: a follower of the progress reads it in the same frame
    leftRailLayout.set(sidebarRailLayout(track.content('list')));
    leftProgress.set(listProgress(track.drawn('list'), shownLeftWidth()));
  });
  useLayoutEffect(() => {
    const places = [...(workspaceRootRef.current?.querySelectorAll<HTMLElement>(':scope > [data-panel-slot]') ?? [])];
    const resized = places.length ? new ResizeObserver(read) : undefined;
    for (const place of places) resized!.observe(place);
    const offLanded = track.onLanded(read);
    return () => { resized?.disconnect(); offLanded(); };
  }, [track, read]);

  const move = useCallback(() => {
    track.to(targets());
    // ❌ read() here: it lays the page out in the click's own task. Opening from the rail the rows are rows from the
    // first frame; folding, until it lands
    leftRailLayout.set(leftRailLayout.get() && sidebarRailLayout(listTarget().content!));
  }, [track, leftRailLayout]);
  const jump = useCallback(() => {
    track.jump(targets());
    read();
  }, [track, read]);
  const setWorkspaceWidth = useCallback((width: number) => {
    if (rootWidth.current === width) return;
    rootWidth.current = width;
    track.measure(width);
    jump();
  }, [track, jump]);

  /** An edge drag under way (rail only): the width it started from. */
  const edgeDragRef = useRef<{ startWidth: number } | null>(null);
  /**
   * A drag that snapped shut passed through the minimum width and left it there; the next open comes back at the width
   * the drag started from instead (nothing was stored, so the next start does too).
   */
  const restoreWidthRef = useRef<number | null>(null);

  const setLeftWidth = useCallback(
    (width: number, options?: { persist?: boolean }) => {
      const next = clampSidebarWidth(width);
      leftWidth.set(next);
      if (options?.persist) writePaneWidth(SIDEBAR_PANE, next);
      jump();
    },
    [leftWidth, jump]
  );

  const setCollapsed = useCallback(
    (_side: 'left', collapsed: boolean) => {
      const open = !collapsed;
      setSidebarFold('left', collapsed);
      setIsLeftOpen(open);
      state.current.open = open;
      const restore = open ? restoreWidthRef.current : null;
      if (restore != null) {
        restoreWidthRef.current = null;
        leftWidth.set(restore);
      }
      move();
    },
    [leftWidth, move]
  );

  const toggleLeft = useCallback(() => {
    setCollapsed('left', isLeftOpen);
  }, [isLeftOpen, setCollapsed]);

  const dragLeftEdge = useCallback(
    (rawWidth: number, maxWidth: number) => {
      // Grabbing the edge mid-animation takes over from the spring (the jump stops it).
      if (!edgeDragRef.current) edgeDragRef.current = { startWidth: restoreWidthRef.current ?? leftWidth.get() };
      const next = sidebarEdgeDrag(rawWidth, { rail: SIDEBAR_RAIL_PX, min: SIDEBAR_MIN_WIDTH_PX, max: Math.min(SIDEBAR_MAX_WIDTH_PX, maxWidth) });
      leftWidth.set(next.width);
      // Below the minimum the list keeps the minimum's layout and is drawn as wide as the pointer says.
      track.jump({ list: { size: sidebarOccupiedWidth(next.progress, next.width, SIDEBAR_RAIL_PX), content: next.width } });
      read();
    },
    [leftWidth, track, read]
  );

  const releaseLeftEdge = useCallback(() => {
    const drag = edgeDragRef.current;
    // Pressed and let go without moving: nothing changed, nothing to snap (❌ reverse a collapse that is still running).
    if (!drag) return;
    edgeDragRef.current = null;
    if (sidebarEdgeSnapsOpen(listProgress(track.drawn('list'), shownLeftWidth()))) {
      restoreWidthRef.current = null;
      writePaneWidth(SIDEBAR_PANE, leftWidth.get());
      setCollapsed('left', false);
    } else {
      restoreWidthRef.current = drag.startWidth;
      setCollapsed('left', true);
    }
  }, [leftWidth, setCollapsed, track]);

  return {
    isLeftOpen,
    leftWidth,
    leftProgress,
    leftRailLayout,
    track,
    workspaceRootRef,
    setWorkspaceWidth,
    setLeftWidth,
    setCollapsed,
    toggleLeft,
    dragLeftEdge,
    releaseLeftEdge,
  };
}

/**
 * The screen's shared inner column (home-column.tsx @@@screen-home): one slot on a track of its own, going to or from nothing held in
 * place (`exit: 'clip'`, the column narrows from its right edge). `edge` = its drawn width, for the handle on that edge.
 */
/** One track for the screen's shared column; the split message area is its fill. */
export function useInnerColumnTrack(): PanelTrack {
  const [track] = useState(() => new PanelTrack([{ id: 'inner', at: { size: 0 }, exit: 'clip' }]));
  return track;
}

/**
 * #2548 whether the rows are laid out as the rail right now (leftRailLayout). Re-renders only when it flips, and in the same
 * task (flushSync): the flip is written in the frame the list's content takes the other width, as are the followers that
 * drop their offsets then (useSidebarProgressFollow, @@@onto-rail); a render left for later drew that frame in neither
 * layout (the bell a frame at its expanded place, outside the rail). The callback keeps its identity: a new one each render
 * re-subscribed in the middle of the value's notifying, and the next subscriber was skipped.
 */
export function useLeftRailLayout(): boolean {
  const { leftRailLayout } = useWorkspaceLayoutContext();
  const [railLayout, setRailLayout] = useState(() => leftRailLayout.get());
  const [flip] = useState(() => (next: boolean) => flushSync(() => setRailLayout(next)));
  useMotionValueEvent(leftRailLayout, 'change', flip);
  return railLayout;
}

/**
 * #2548 an element of the sidebar that moves with its open/close progress (0 = the rail, 1 = expanded):
 * `follow` writes the element's own style for a progress, on mount and on every change. Each element is written on its own
 * (opacity, padding, a mask), ❌ a CSS variable on the content layer: a custom property inherits, so writing one there each
 * frame restyled every element under it (~37k with the rows mounted, 210–790 ms a frame), read or not.
 */
export function useSidebarProgressFollow<T extends HTMLElement>(
  follow: (element: T, progress: number, railLayout: boolean) => void
): RefObject<T | null> {
  // Outside a workspace layout (a page without one) the element is drawn expanded.
  const layout = useContext(WorkspaceLayoutContext);
  const leftProgress = layout?.leftProgress;
  const leftRailLayout = layout?.leftRailLayout;
  const ref = useRef<T | null>(null);
  const followRef = useRef(follow);
  followRef.current = follow;
  useLayoutEffect(() => {
    const write = () => {
      const progress = leftProgress ? clamp01(leftProgress.get()) : 1;
      const railLayout = leftRailLayout?.get() ?? false;
      if (ref.current) followRef.current(ref.current, progress, railLayout);
    };
    write();
    const unsubscribe = [leftProgress?.on('change', write), leftRailLayout?.on('change', write)];
    return () => unsubscribe.forEach((off) => off?.());
  }, [leftProgress, leftRailLayout]);
  return ref;
}

export function WorkspaceLayoutContextProvider({ children }: { children: ReactNode }) {
  const value = useWorkspaceLayoutService();
  return (
    <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>
  );
}

export function useWorkspaceLayoutContext() {
  const context = useContext(WorkspaceLayoutContext);
  if (!context) {
    throw new Error(
      'useWorkspaceLayoutContext must be used within a WorkspaceLayoutContextProvider'
    );
  }
  return context;
}
