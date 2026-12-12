import { useCallback, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@renderer/utils/utils';
import type { PanelTrack } from './panel-track';

/**
 * One slot of a PanelTrack (panel-track.ts): its place in the flow, the window that clips it there, and its content.
 * Sizes are written by the track only; this renders the three boxes and hands them over. The window clips along the
 * track only. `windowProps` go on the window (the box the panel is seen through: data attributes, z, a hidden style).
 * `fill`: the track's fill in the same three boxes (it takes the rest, nothing clips it), so a child that becomes or
 * stops being the last of a cut keeps its nodes (TrackCut).
 * The sizes on the three boxes are the writing track's: a slot that changes role (fill or not) or axis (a cut turned from
 * side by side to stacked) starts clean, ❌ keeps the width the row wrote when the column writes only heights.
 */
export function PanelSlot({
  track,
  id,
  axis = 'x',
  className,
  windowProps,
  fill = false,
  edge,
  children,
}: {
  track: PanelTrack;
  id: string;
  /** The track's axis (PanelTrack): a slot in a row, or in a column. */
  axis?: 'x' | 'y';
  className?: string;
  windowProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
  fill?: boolean;
  /** In the place, outside the window's clip: what is drawn on the slot's edge (a divider, a resize handle). */
  edge?: ReactNode;
  children: ReactNode;
}) {
  const nodes = useRef<{ place?: HTMLDivElement | null; window?: HTMLDivElement | null; content?: HTMLDivElement | null }>({});
  const role = useRef({ fill, axis });
  const attach = useCallback(() => {
    const { place, window, content } = nodes.current;
    // Became the fill or stopped being it, or turned axis: what the other track wrote goes, the new track writes its own.
    if ((role.current.fill !== fill || role.current.axis !== axis) && place && window && content) {
      role.current = { fill, axis };
      for (const { style } of [place, window, content]) {
        style.width = style.height = style.left = style.top = style.right = style.bottom = '';
        style.maskImage = style.transform = '';
      }
      window.inert = false;
    }
    const all = place && window && content ? { place, window, content } : null;
    if (fill) track.attachFill(all);
    else track.attach(id, all);
  }, [track, id, fill, axis]);
  const ref = (key: 'place' | 'window' | 'content') => (element: HTMLDivElement | null) => {
    nodes.current[key] = element;
    attach();
  };
  return (
    <div
      ref={ref('place')}
      data-panel-slot={fill ? undefined : id}
      data-panel-fill={fill ? '' : undefined}
      className={cn(
        fill ? 'relative min-h-0 min-w-0 flex-1' : 'relative shrink-0', axis === 'x' ? 'h-full' : 'w-full', className
      )}
    >
      <div
        {...windowProps}
        ref={ref('window')}
        className={cn('absolute inset-0', axis === 'x' ? 'overflow-x-clip' : 'overflow-y-clip', windowProps?.className)}
      >
        <div ref={ref('content')} className={cn('absolute top-0 left-0', fill ? 'size-full' : axis === 'x' ? 'h-full' : 'w-full')}>
          {children}
        </div>
      </div>
      {/* The edge comes and goes in a box that stays: the window's siblings never change, so a handle mounting with a
          fold ❌ flips the window's :last-child and restyles all the content under it (rules like `:last-child *`). */}
      <div className="contents">{edge}</div>
    </div>
  );
}
