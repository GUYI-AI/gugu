import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { IconButton } from '@/components/ui/IconButton';
import { Hint } from '@/components/ui/Tooltip';
import { PanelRightOpen } from '@/lib/icons';
import { fitLiveWindow } from './geometry';
import type { LiveWindowAction, LiveWindowPresentation, LiveWindowSource } from './types';
import { useLiveWindowLabels } from './desktop-labels';
import { LiveWindowDisconnected } from './LiveWindowHeaderIcon';

// Every source opens in the same box (Browser and Computer alike); a tall page shrinks into it rather than towering.
const DEFAULT_BOX = { width: 240, height: 195 }, MIN_WIDTH = 120, GAP = 16;
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
type Corner = typeof CORNERS[number];
type Gesture = { corner: Corner | null; x: number; y: number; left: number; top: number; width: number; height: number; moved: boolean };

export function DesktopLiveWindow({ source, sources = [source], state, connected = true, dispatch, openTab, children }: {
  source: LiveWindowSource & { picture: ReactNode }; state: LiveWindowPresentation;
  sources?: readonly LiveWindowSource[];
  connected?: boolean;
  dispatch(action: LiveWindowAction): void;
  /** Bring the source's own tab forward beside the chat. */
  openTab?(): void;
  children?: ReactNode;
}) {
  const t = useLiveWindowLabels(), root = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 0, composerTop: 0 });
  const gesture = useRef<Gesture | null>(null);
  const switchSources = sources.some(item => item.kind === 'browser') && sources.some(item => item.kind === 'computer');
  const sourceTabsHeight = switchSources ? 32 : 0;
  // The picture keeps the source's aspect ratio at any size; the person sets the width by dragging a corner, and the
  // width they chose is kept.
  const room = { width: bounds.width - 2 * GAP, height: bounds.composerTop - 2 * GAP - sourceTabsHeight };
  const box = state.small.width ? { width: state.small.width, height: room.height } : DEFAULT_BOX;
  const fit = fitLiveWindow(source.size, { width: Math.min(box.width, room.width), height: Math.min(box.height, room.height) });
  const width = fit?.width ?? 0, height = fit?.height ?? 0;
  // Position is stored as a share of the free space, so the window stays put when the chat resizes.
  const freeX = (w: number) => Math.max(0, bounds.width - w - 2 * GAP);
  const freeY = (h: number) => Math.max(0, bounds.composerTop - h - sourceTabsHeight - 2 * GAP);
  const share = (offset: number, free: number) => (offset - GAP) / Math.max(1, free);
  const left = state.small.x === undefined ? bounds.width - width - GAP : state.small.x * freeX(width) + GAP;
  const top = state.small.y === undefined
    ? Math.max(GAP, bounds.composerTop - height - sourceTabsHeight - GAP) : state.small.y * freeY(height) + GAP;
  useLayoutEffect(() => {
    const element = root.current; if (!element) return;
    const body = element.closest('[data-live-window-conversation]');
    let composer: Element | undefined;
    const measure = () => {
      const next = ['[data-chat-composer-placement]', '[data-chat-bottom-dock]', '[data-region="composer"]']
        .flatMap(selector => [...body?.querySelectorAll(selector) ?? []])
        .find(candidate => candidate.getBoundingClientRect().height > 0);
      if (next !== composer) { if (composer) observer.unobserve(composer); composer = next; if (composer) observer.observe(composer); }
      const box = element.getBoundingClientRect();
      const composerTop = composer ? Math.max(0, Math.min(box.height, composer.getBoundingClientRect().top - box.top)) : Math.max(0, box.height - 128);
      setBounds(current => current.width === box.width && current.composerTop === composerTop ? current
        : { width: box.width, composerTop });
    };
    const observer = new ResizeObserver(measure); observer.observe(element);
    const discover = new MutationObserver(measure); if (body) discover.observe(body, { childList: true, subtree: true });
    measure(); return () => { observer.disconnect(); discover.disconnect(); };
  }, []);
  const begin = (corner: Corner | null) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    event.preventDefault(); event.stopPropagation();
    gesture.current = { corner, x: event.clientX, y: event.clientY, left, top, width, height, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current; if (!start || !fit) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 4 && !start.moved) return;
    start.moved = true;
    if (!start.corner) {
      dispatch({ type: 'position', small: { ...state.small, x: share(start.left + dx, freeX(width)), y: share(start.top + dy, freeY(height)) } });
      return;
    }
    // Follow whichever axis the pointer pulled further, keep the aspect ratio, and hold the opposite corner still.
    const aspect = start.width / start.height, west = start.corner.endsWith('left'), north = start.corner.startsWith('top');
    const pulled = Math.max(start.width + (west ? -dx : dx), (start.height + (north ? -dy : dy)) * aspect);
    const max = Math.min(room.width, room.height * aspect);
    const w = Math.max(Math.min(MIN_WIDTH, max), Math.min(max, pulled)), h = w / aspect;
    const nextLeft = west ? start.left + start.width - w : start.left, nextTop = north ? start.top + start.height - h : start.top;
    dispatch({ type: 'position', small: { ...state.small, width: w, x: share(nextLeft, freeX(w)), y: share(nextTop, freeY(h)) } });
  };
  const end = () => { gesture.current = null; };
  const handlers = { onPointerMove: move, onPointerUp: end, onPointerCancel: end };
  return <div ref={root} className="pointer-events-none absolute inset-0 z-10" data-live-window-layer>
    {children}
    {fit && <section data-live-window={state.mode} data-source-kind={source.kind}
      className="group pointer-events-auto absolute cursor-grab overflow-hidden rounded-xl bg-background-1 shadow-[var(--shadow-lift)] active:cursor-grabbing"
      style={{ left, top, width, height: height + sourceTabsHeight, touchAction: 'none' }} onPointerDown={begin(null)} {...handlers}>
      {switchSources && <div role="tablist" aria-label={t('sources')} className="flex h-8 items-center gap-1 px-1">
        {sources.map(item => <button key={item.id} type="button" role="tab" aria-selected={item.id === source.id}
          data-live-window-tab onClick={() => dispatch({ type: 'select-source', sourceId: item.id })}>{t(item.kind === 'browser' ? 'web' : 'computer')}</button>)}
      </div>}
      {/* A picture to watch: the person operates the source in its own tab ("Open in sidebar"). */}
      <div data-live-window-picture data-live-window-stale={!connected || undefined} className="pointer-events-none relative" style={{ width, height }}>{source.picture}<LiveWindowDisconnected connected={connected} /></div>
      {/* Clear of the resize corner (14px); hidden by opacity, not visibility, so the keyboard still reaches it. */}
      {openTab && <Hint label={t('sidebar')} side="top" sideOffset={6}><IconButton size="sm" aria-label={t('sidebar')} onClick={openTab} style={{ top: sourceTabsHeight + 8 }}
        className="gg-live-window-act absolute right-2 z-[1] opacity-0 focus-visible:opacity-100 group-hover:opacity-100"><PanelRightOpen /></IconButton></Hint>}
      {CORNERS.map(corner => <div key={corner} data-live-window-resize={corner}
        className={`absolute size-3.5 ${corner.startsWith('top') ? 'top-0' : 'bottom-0'} ${corner.endsWith('left') ? 'left-0' : 'right-0'} ${corner === 'top-left' || corner === 'bottom-right' ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}`}
        onPointerDown={begin(corner)} {...handlers} />)}
    </section>}
  </div>;
}
