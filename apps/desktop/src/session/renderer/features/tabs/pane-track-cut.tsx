import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { setDragShield } from '@renderer/lib/drag-shield';
import { KEYBOARD_STEP_PX } from '@renderer/lib/layout/panel-resize-handle';
import { PanelSlot } from '@renderer/lib/layout/panel-slot';
import { PanelTrack } from '@renderer/lib/layout/panel-track';
import { cn } from '@renderer/utils/utils';

interface TrackCutChild {
  id: string;
  /** The least this child may be along the cut (px). */
  min: number;
  /** Keeps the size its share gives it: the dividers beside it neither drag nor take keys (a folded section). */
  fixed?: boolean;
  node: ReactNode;
}

type TrackCutProps = {
  axis: 'x' | 'y';
  /** Each child's share (%); or the shares for the span the cut measures (a child kept at a width in px). */
  shares: readonly number[] | ((span: number) => readonly number[]);
  items: readonly TrackCutChild[];
  animate: boolean;
  /** Dividers neither drag nor take keys (a page in full screen over the cut). */
  disabled?: boolean;
  /** The person moved a divider: the cut's new shares, and the span (px, less the dividers) they are of. */
  onShares: (shares: number[], span: number) => void;
  onEqualize: () => void;
  /** The track came to rest (a move landed, or a jump). */
  onLanded?: () => void;
  /** A divider with a gesture of its own (the chat workspace's): its index, ref, pointer and extra attributes. */
  divider?: { at: number; ref: RefObject<HTMLDivElement | null>; onPointerDown: (event: PointerEvent<HTMLDivElement>) => void; props: Record<string, unknown> };
  /** Its pages are cards meeting at the divider's line: one coming or going slides with its edge, opaque (PanelTrack). */
  hardEdges?: boolean;
  /** Drawn over the cut (the chat workspace's collapse preview). */
  children?: ReactNode;
};

function useCutTrack(
  { axis, items, animate, hardEdges }: Pick<TrackCutProps, 'axis' | 'items' | 'animate'> & { hardEdges: boolean },
  extent: RefObject<number>,
) {
  const ids = items.map((item) => item.id);
  const idsKey = ids.join(',');
  const last = useRef<{ track: PanelTrack | null; ids: string[] }>({ track: null, ids: [] });
  // Another set of children is another track. A last child added comes in from where the cut's end was drawn; the rest
  // are placed where they are, ❌ moved there.
  const { track, entering } = useMemo(() => {
    const was = last.current;
    const entering = animate && was.track !== null && ids.length === was.ids.length + 1 && was.ids.every((id, at) => id === ids[at]);
    const drawnSlots = was.ids.slice(0, -1).reduce((sum, id) => sum + (was.track?.drawn(id) ?? 0), 0);
    const at = (id: string) => (entering ? (id === was.ids.at(-1) ? extent.current - drawnSlots : was.track!.drawn(id)) : 0);
    const next = new PanelTrack(ids.slice(0, -1).map((id) => ({ id, at: { size: at(id) } })), axis, extent.current);
    last.current = { track: next, ids };
    return { track: next, entering };
  }, [idsKey, axis]);
  track.hardEdges = hardEdges;
  return { ids, track, entering };
}

function useCutGeometry(
  { shares, items }: Pick<TrackCutProps, 'shares' | 'items'>,
  ids: string[],
  extent: RefObject<number>,
) {
  const span = () => Math.max(0, extent.current - (items.length - 1));
  // The shares and the children (their minimums change with what the cut shows) are read when placed, ❌ as they were
  // when a callback was made: the resize observer's lives as long as the track.
  const sharesFor = useRef(shares);
  sharesFor.current = shares;
  const itemsFor = useRef(items);
  itemsFor.current = items;
  const sharesNow = (): readonly number[] => (typeof sharesFor.current === 'function' ? sharesFor.current(span()) : sharesFor.current);
  /** The children's minimums, shrunk alike when together they do not fit the cut: each child keeps its part, ❌ runs off it. */
  const minsNow = () => {
    const mins = itemsFor.current.map((item) => item.min);
    const fit = Math.min(1, span() / Math.max(1, mins.reduce((sum, min) => sum + min, 0)));
    return mins.map((min) => min * fit);
  };
  /** Each child's px: its share, but at least its minimum, taken from those above theirs (a narrow cut). */
  const sizes = () => {
    const whole = span();
    const mins = minsNow();
    const px = mins.map((_, at) => (whole * (sharesNow()[at] ?? 0)) / 100);
    const short = mins.reduce((sum, min, at) => sum + Math.max(0, min - px[at]), 0);
    const spare = mins.reduce((sum, min, at) => sum + Math.max(0, px[at] - min), 0);
    const give = spare > 0 ? Math.min(1, short / spare) : 0;
    return px.map((value, at) => Math.max(mins[at], value - Math.max(0, value - mins[at]) * give));
  };
  // A child at nothing has no divider after it (the pixel is its neighbour's). A pane is laid out at its drawn size in
  // every frame of a move.
  const targets = () => {
    const px = sizes();
    return Object.fromEntries(ids.slice(0, -1).map((id, at) => [id, { size: px[at] + (sharesNow()[at] !== 0 ? 1 : 0), reflows: !itemsFor.current[at].fixed }]));
  };
  // Beside a child at nothing (a page the chat workspace does not show) there is no edge: no divider, its pixel the page's.
  const edgeless = (at: number) => sharesNow()[at] === 0 || sharesNow()[at + 1] === 0;

  /** Shares with divider `at` moved to `edge` px from the cut's start, both of its neighbours kept at their minimum. */
  const sharesAt = (at: number, edge: number): number[] => {
    const whole = span();
    const now = sharesNow();
    const px = sizes();
    const before = px.slice(0, at).reduce((sum, value) => sum + value, 0) + at;
    const pair = px[at] + px[at + 1];
    const mins = minsNow();
    const first = Math.min(pair - mins[at + 1], Math.max(mins[at], edge - before));
    const next = [...now];
    const total = next[at] + next[at + 1];
    next[at] = whole > 0 ? (first / whole) * 100 : next[at];
    next[at + 1] = total - next[at];
    return next;
  };
  const edgeOf = (at: number) => sizes().slice(0, at + 1).reduce((sum, value) => sum + value, 0) + at;

  return { span, sharesNow, targets, edgeless, sharesAt, edgeOf };
}

type CutGeometry = ReturnType<typeof useCutGeometry>;

function useCutPlacement(
  { axis, animate, onLanded }: Pick<TrackCutProps, 'axis' | 'animate' | 'onLanded'>,
  { track, entering }: ReturnType<typeof useCutTrack>,
  { rootRef, extent, dragging, moved }: {
    rootRef: RefObject<HTMLDivElement | null>;
    extent: RefObject<number>;
    dragging: RefObject<boolean>;
    moved: RefObject<boolean>;
  },
  { sharesNow, targets }: Pick<CutGeometry, 'sharesNow' | 'targets'>,
) {
  const landedRef = useRef(onLanded);
  landedRef.current = onLanded;
  useLayoutEffect(() => track.onLanded(() => landedRef.current?.()), [track]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = (next: number) => {
      if (next === extent.current) return;
      extent.current = next;
      track.measure(next);
      track.jump(targets());
    };
    measure(axis === 'x' ? root.clientWidth : root.clientHeight);
    // The size the observer delivers (the cut has no padding or scrollbar: its content box is its client box, rounded as
    // clientWidth is), ❌ the box read again: in a panel's frame an earlier observer of the same delivery has written styles,
    // and the read laid the whole page out again for them.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(Math.round(axis === 'x' ? entry.contentRect.width : entry.contentRect.height));
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [track]);

  // @@@mount-lands — a cut not yet on screen has nowhere to move from: every share it gets before its first frame is
  // placed. A chat workspace learns only on attaching that its tools are hidden; mounted again (its page re-drawn), it
  // was springing the hidden page shut from the saved split.
  const drawn = useRef(false);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => { drawn.current = true; });
    return () => cancelAnimationFrame(frame);
  }, []);

  const sharesKey = sharesNow().join(',');
  const placed = useRef<PanelTrack | null>(null);
  useLayoutEffect(() => {
    const first = placed.current !== track;
    placed.current = track;
    const byHand = moved.current || dragging.current;
    moved.current = false;
    const moves = animate && drawn.current && (!first || entering) && !byHand && extent.current > 0;
    if (moves) track.to(targets());
    else {
      track.jump(targets());
      landedRef.current?.();
    }
  }, [sharesKey, track]);
}

function cutDividerHandlers(
  { axis, onShares }: Pick<TrackCutProps, 'axis' | 'onShares'>,
  { rootRef, dragging, moved }: {
    rootRef: RefObject<HTMLDivElement | null>;
    dragging: RefObject<boolean>;
    moved: RefObject<boolean>;
  },
  { span, sharesAt, edgeOf }: Pick<CutGeometry, 'span' | 'sharesAt' | 'edgeOf'>,
) {
  const userShares = (next: number[]) => {
    moved.current = true;
    onShares(next, span());
  };
  const drag = (at: number) => (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle: HTMLDivElement = event.currentTarget;
    const root = rootRef.current!;
    const start = root.getBoundingClientRect()[axis === 'x' ? 'left' : 'top'];
    const grab = (axis === 'x' ? event.clientX : event.clientY) - start - edgeOf(at);
    dragging.current = true;
    setDragShield(true);
    handle.setPointerCapture(event.pointerId);
    const gesture = new AbortController();
    const { signal } = gesture;
    handle.addEventListener('pointermove', (next) => userShares(sharesAt(at, (axis === 'x' ? next.clientX : next.clientY) - start - grab)), { signal });
    const end = () => { dragging.current = false; setDragShield(false); gesture.abort(); };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, end, { signal });
  };
  const step = (at: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const forth = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== back && event.key !== forth) return;
    event.preventDefault();
    userShares(sharesAt(at, edgeOf(at) + (event.key === forth ? KEYBOARD_STEP_PX : -KEYBOARD_STEP_PX)));
  };

  return { drag, step };
}

function resizeDivider(
  { axis, at, inert, own, sharesNow, edgeless, dragging, drag, step, onEqualize }:
    Pick<TrackCutProps, 'axis' | 'onEqualize'> & Pick<CutGeometry, 'sharesNow' | 'edgeless'> &
    ReturnType<typeof cutDividerHandlers> & {
      at: number;
      inert: boolean | undefined;
      own: TrackCutProps['divider'];
      dragging: RefObject<boolean>;
    },
) {
  return (
    <div
      ref={own ? (element) => { own.ref.current = element; } : undefined}
      role="separator"
      tabIndex={inert ? -1 : 0}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(sharesNow()[at] ?? 0)}
      aria-disabled={inert || undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      data-slot="resizable-handle"
      className={cn(
        'absolute bg-[var(--border-subtle)] focus-visible:outline-hidden after:absolute',
        axis === 'x'
          ? 'top-0 right-0 h-full w-px cursor-col-resize after:inset-y-0 after:-left-1 after:w-2'
          : 'bottom-0 left-0 h-px w-full cursor-row-resize after:inset-x-0 after:-top-1 after:h-2',
        own && 'touch-none',
        inert && 'pointer-events-none',
        edgeless(at) && 'invisible'
      )}
      style={{ zIndex: 'var(--z-pane-divider)' }}
      onPointerDown={inert ? undefined : own ? (event) => { dragging.current = true; own.onPointerDown(event); } : drag(at)}
      onPointerUp={own ? () => { dragging.current = false; } : undefined}
      onKeyDown={inert ? undefined : step(at)}
      onDoubleClick={own || inert ? undefined : onEqualize}
      {...own?.props}
    />
  );
}

/**
 * @@@track-cut — a cut (the pane tree's, the screen's blocks, the changes sections) as a PanelTrack: every child but the
 * last is a slot holding its share of the measured span plus the one-pixel divider drawn over its far edge; the last takes
 * the rest. `animate`: a change of shares moves on the spring, and so does a last child coming (a side page opening); a
 * drag, a resize and any other set of children jump.
 */
export function TrackCut({
  axis,
  shares,
  items,
  animate,
  disabled = false,
  onShares,
  onEqualize,
  onLanded,
  divider,
  hardEdges = false,
  children,
}: TrackCutProps) {
  const extent = useRef(0);
  const trackState = useCutTrack({ axis, items, animate, hardEdges }, extent);
  const { track, ids } = trackState;
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  // The person moved a divider: the shares that come of it are placed, ❌ moved on the spring.
  const moved = useRef(false);
  const geometry = useCutGeometry({ shares, items }, ids, extent);
  const { sharesNow, edgeless } = geometry;
  useCutPlacement({ axis, animate, onLanded }, trackState, { rootRef, extent, dragging, moved }, geometry);
  const { drag, step } = cutDividerHandlers({ axis, onShares }, { rootRef, dragging, moved }, geometry);
  const size = axis === 'x' ? 'width' : 'height';

  return (
    // Clipped along the track only, ❌ hidden (a hidden box is scrolled when a page still off the edge takes focus).
    <div
      ref={rootRef}
      className={cn(
        'relative flex h-full w-full min-h-0 min-w-0', axis === 'y' ? 'flex-col overflow-y-clip' : 'overflow-x-clip'
      )}
      data-track-cut={axis}
    >
      {items.map((item, at) => {
        const fill = at === items.length - 1;
        const own = divider?.at === at ? divider : undefined;
        const inert = fill || disabled || item.fixed || items[at + 1].fixed;
        // The divider is its slot's far edge, drawn in the slot's place: where the edge is in every frame.
        const edge = fill ? null : resizeDivider({
          axis, at, inert, own, sharesNow, edgeless, dragging, drag, step, onEqualize,
        });
        return (
          <PanelSlot key={item.id} track={track} id={item.id} axis={axis} fill={fill} edge={edge}>
            {/* A slot's last pixel is the divider's. */}
            <div style={{
              display: 'flex', flexDirection: 'column', [size]: fill || edgeless(at) ? '100%' : 'calc(100% - 1px)',
              [axis === 'x' ? 'height' : 'width']: '100%'
            }}>{item.node}</div>
          </PanelSlot>
        );
      })}
      {children}
    </div>
  );
}
