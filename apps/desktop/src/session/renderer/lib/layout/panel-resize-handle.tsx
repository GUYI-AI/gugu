import { useEffect, useRef, type ComponentPropsWithRef, type CSSProperties } from 'react';
import { cn } from '@renderer/utils/utils';

/**
 * 拖分隔条到目标宽度的一半以下就判定为"收起"(Codex 同款:它的 `min * 0.5`)。
 * 比"拖到 0 才算收起"好用得多 —— 手不用拖到底,而且松手位置离阈值远,不会误判。
 */
export const PANEL_SNAP_RATIO = 0.5;

/** 键盘调宽的步长:会话页的边与分栏的分界线(TrackCut)同一档,纯键盘用户也调得动。 */
export const KEYBOARD_STEP_PX = 16;
/** Wider drag targets keep the same centered hover and focus tint as the inner sidebar. */
const DEFAULT_STRIP_PX = 4;

/** Shared horizontal resize affordance; callers own the panel's drag behavior and hit geometry. */
export function PanelResizeSurface({ className, children, ...props }: ComponentPropsWithRef<'div'>) {
  return <div {...props} className={cn(
    'cursor-col-resize hover:[&>[data-panel-resize-indicator]]:opacity-100 focus-visible:[&>[data-panel-resize-indicator]]:opacity-100',
    className,
  )}>
    {children}
    <span
      aria-hidden
      data-panel-resize-indicator=""
      className="pointer-events-none absolute inset-0 mx-auto bg-border/60 opacity-0 transition-opacity"
      style={{ maxWidth: DEFAULT_STRIP_PX }}
    />
  </div>;
}

interface PanelResizeHandleProps {
  /** 面板当前的目标宽(px)。拖拽以它为基准,而不是读 DOM —— 读 DOM 会读到动画中的中间值。 */
  getSize: () => number;
  minSize: number;
  maxSize: () => number;
  /** 拖拽过程中每一帧的新宽度(已 clamp)。 */
  onSize: (size: number) => void;
  /** 松手:最终宽度,调用方负责持久化。拖不收起,拖到 minSize 就停住(收起有各自的钮,或 `follow`)。 */
  onSizeCommit: (size: number) => void;
  onToggle?: () => void;
  onDraggingChange?: (dragging: boolean) => void;
  /**
   * #2548 a panel that collapses to a rail instead of away: no collapse threshold mid-drag. Every move hands over the raw
   * size the pointer asks for (unclamped) and the caller makes the panel follow it; letting go hands over to the caller,
   * which snaps. The keyboard steps go the same way. Given, onSize / onCollapse / onSizeCommit are not called.
   */
  follow?: { onMove: (rawSize: number) => void; onRelease: () => void };
  ariaLabel: string;
  className?: string;
  /** The anchor name its drag guard is placed by (PanelResizeDragGuard). */
  anchor?: string;
  hitWidth?: number;
  isSidebar?: boolean;
}

/**
 * 侧栏 / 工作区面板的拖拽分隔条。
 *
 * 分隔条只负责把指针位移翻译成宽度;宽度在屏上怎么走归 PanelTrack(panel-track.ts)。
 *
 * 它画在面板那一格的远端边上(PanelSlot 的 `edge`):格子每一帧画多宽,它就在那条边上,不用另外摆位。
 * **不占流内位置**(绝对定位贴在边界外侧):占位的话面板一开始收起它就整条消失,主区会先横跳一个把手宽再开始滑。
 * 可见的线只在 hover 时才出现,画在边界正中。
 * @@@edge-outside — 命中带从边界往外,不伸进面板:面板自己的滚动条就画在这条边上(4px),骑在边界上的命中带
 * 会把它盖掉一半(内层栏)甚至整条(左栏),滚动条就拖不动了。
 *
 * 收起成一列(#2548,`follow`)的面板:拖的时候整块跟手,松手才由调用方吸到近的那一态。
 */
export function PanelResizeHandle({
  getSize,
  minSize,
  maxSize,
  onSize,
  onSizeCommit,
  onToggle,
  onDraggingChange,
  follow,
  ariaLabel,
  className,
  anchor,
  hitWidth = DEFAULT_STRIP_PX,
  isSidebar,
}: PanelResizeHandleProps) {
  const activeDrag = useRef<AbortController | null>(null);
  useEffect(() => () => activeDrag.current?.abort(), []);

  const clampSize = (size: number) => Math.max(minSize, Math.min(maxSize(), size));

  const applyDelta = (deltaPx: number, startSize: number) => {
    const next = clampSize(startSize + deltaPx);
    onSize(next);
    return next;
  };

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || activeDrag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const host = handle.ownerDocument.defaultView;
    if (!host) return;
    const { pointerId, clientX: startX } = event;
    const startSize = getSize();
    let lastX = startX;
    let moved = false;
    const controller = new AbortController();
    activeDrag.current = controller;

    const finish = (endX = lastX) => {
      controller.abort();
      activeDrag.current = null;
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      onDraggingChange?.(false);
      if (follow) follow.onRelease();
      else onSizeCommit(clampSize(startSize + endX - startX));
    };

    // The window keeps receiving events over the workspace even if the moving handle loses pointer capture.
    const options = { capture: true, signal: controller.signal };
    host.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if ((move.buttons & 1) === 0) {
        finish();
        return;
      }
      lastX = move.clientX;
      if (isSidebar && !moved) {
        if (Math.abs(lastX - startX) < 4) return;
        moved = true;
      }
      if (follow) follow.onMove(startSize + lastX - startX);
      else applyDelta(lastX - startX, startSize);
    }, options);
    host.addEventListener('pointerup', (up) => {
      if (up.pointerId !== pointerId) return;
      const toggle = isSidebar && !moved && Math.hypot(up.clientX - startX, up.clientY - event.clientY) < 4;
      finish(up.clientX);
      if (toggle) onToggle?.();
    }, options);
    host.addEventListener('pointercancel', (cancel) => {
      if (cancel.pointerId === pointerId) finish();
    }, options);
    host.addEventListener('blur', () => finish(), { signal: controller.signal });
    // Synthetic events used by the renderer tests have no native pointer to capture.
    if (event.isTrusted) handle.setPointerCapture?.(pointerId);
    onDraggingChange?.(true);
  };

  return (
    <PanelResizeSurface
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-keyshortcuts={onToggle ? 'Enter' : undefined}
      tabIndex={0}
      data-panel-resize-handle=""
      data-sidebar-resize-handle={isSidebar || undefined}
      className={cn(
        // 与面板同档 z-40,靠 DOM 序压过旁边的主区:同档后挂载者在上。不抬的话贴在边界外的命中带被主区盖住。
        'absolute inset-y-0 z-40 touch-none outline-none',
        // The line stays centred on the edge, which is the strip's left side.
        '[&>[data-panel-resize-indicator]]:right-auto [&>[data-panel-resize-indicator]]:-left-0.5 [&>[data-panel-resize-indicator]]:w-1',
        className
      )}
      style={{ width: hitWidth, right: -hitWidth, anchorName: anchor } as CSSProperties}
      onPointerDown={beginDrag}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && onToggle) {
          event.preventDefault();
          if (!event.repeat) onToggle();
          return;
        }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? KEYBOARD_STEP_PX : -KEYBOARD_STEP_PX;
        if (follow) {
          follow.onMove(getSize() + delta);
          follow.onRelease();
          return;
        }
        onSizeCommit(applyDelta(delta, getSize()));
      }}
    />
  );
}

/**
 * 把手的拖拽守卫:与把手同一块几何、no-drag,排在把手两侧的面板**后面**。
 *
 * 窗口拖拽区按文档顺序叠,后来的盖前面的。把手骑在边界上,排在右边那块面板前面;右边面板里压到把手的拖拽带
 * (页签条、会话页顶栏带)会把那半截盖成「拖窗口」,按下去拖走的是窗口(mac 原生指针实测)。守卫排在后面,
 * 它的 no-drag 压得住。它只管拖拽区:不可点(pointer-events:none,指针照旧落在把手上)、不进焦点和读屏顺序,
 * ❌ 把把手本身挪到面板后面(那样 Tab 和读屏会在整个主区之后才走到分隔条)。
 */
export function PanelResizeDragGuard({ anchor }: { anchor: string }) {
  // The handle's own box (its anchor), wherever its slot's edge is drawn: one geometry, ❌ a second copy of the edge.
  const style = { positionAnchor: anchor, left: 'anchor(left)', width: 'anchor-size(width)' } as CSSProperties;
  return (
    <div
      aria-hidden
      data-panel-resize-drag-guard=""
      className="pointer-events-none absolute inset-y-0 [-webkit-app-region:no-drag]"
      style={style}
    />
  );
}
