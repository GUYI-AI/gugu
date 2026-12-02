import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { IconButton } from '@/components/ui/IconButton';
import { Maximize2, Minimize2, ExternalLink, X } from '@/lib/icons';
import { fitLiveWindow } from './geometry';
import type { LiveWindowAction, LiveWindowPresentation, LiveWindowSource } from './types';
import { useLiveWindowLabels } from './desktop-labels';
import { LiveWindowDisconnected } from './LiveWindowHeaderIcon';

function useLiveWindowBounds(root: RefObject<HTMLDivElement | null>) {
  const [bounds, setBounds] = useState({ width: 0, composerTop: 0 });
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
  }, [root]);
  return bounds;
}

function liveWindowPlacement(
  size: LiveWindowSource['size'],
  small: LiveWindowPresentation['small'],
  bounds: ReturnType<typeof useLiveWindowBounds>,
  enlarged: boolean,
  toolbarHeight: number,
  sourceTabsHeight: number,
) {
  // Keep the composer reachable while the enlarged picture overlaps the transcript.
  const fit = fitLiveWindow(size, {
    width: enlarged ? Math.min(640, bounds.width * .55) : Math.min(240, bounds.width - 32),
    height: bounds.composerTop - 32 - toolbarHeight - sourceTabsHeight,
  });
  const width = fit?.width ?? 0, height = fit?.height ?? 0;
  const left = enlarged ? bounds.width - width - 16 : small.x === undefined
    ? bounds.width - width - 16 : small.x * Math.max(0, bounds.width - width - 32) + 16;
  const top = enlarged ? 16 : small.y === undefined
    ? Math.max(16, bounds.composerTop - height - sourceTabsHeight - 16) : small.y * Math.max(0, bounds.composerTop - height - sourceTabsHeight - 32) + 16;
  return { fit, width, height, left, top };
}

export function DesktopLiveWindow({ source, sources = [source], state, connected = true, dispatch, children }: {
  source: LiveWindowSource & { picture: ReactNode }; state: LiveWindowPresentation;
  sources?: readonly LiveWindowSource[];
  connected?: boolean;
  dispatch(action: LiveWindowAction): void; children?: ReactNode;
}) {
  const t = useLiveWindowLabels(), root = useRef<HTMLDivElement>(null);
  const bounds = useLiveWindowBounds(root);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const enlarged = state.mode === 'enlarged';
  const switchSources = sources.some(item => item.kind === 'browser') && sources.some(item => item.kind === 'computer');
  const sourceTabsHeight = switchSources ? 32 : 0;
  const toolbarHeight = enlarged ? 40 : 0;
  const { fit, width, height, left, top } = liveWindowPlacement(source.size, state.small, bounds, enlarged, toolbarHeight, sourceTabsHeight);
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current; if (!start || !fit) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 4 && !start.moved) return;
    start.moved = true;
    dispatch({ type: 'position', small: { corner: 'bottom-right',
      x: (start.left + dx - 16) / Math.max(1, bounds.width - width - 32),
      y: (start.top + dy - 16) / Math.max(1, bounds.composerTop - height - sourceTabsHeight - 32) } });
  };
  return <div ref={root} className="pointer-events-none absolute inset-0 z-10" data-live-window-layer>
    {children}
    {fit && <section data-live-window={state.mode} data-source-kind={source.kind}
      className="group pointer-events-auto absolute overflow-hidden rounded-xl border border-border bg-background-1 shadow-lg"
      style={{ left, top, width, height: height + toolbarHeight + sourceTabsHeight, touchAction: enlarged ? undefined : 'none' }}
      onPointerDown={event => {
        if (enlarged || (event.target as HTMLElement).closest('button')) return;
        drag.current = { x: event.clientX, y: event.clientY, left, top, moved: false }; event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      {enlarged && <div className="flex h-10 items-center justify-end gap-1 px-1">
        <IconButton size="sm" aria-label={t('minimize')} onClick={() => dispatch({ type: 'minimize' })}><Minimize2 /></IconButton>
        <IconButton size="sm" aria-label={t('tab')} onClick={() => dispatch({ type: 'show-tab' })}><ExternalLink /></IconButton>
      </div>}
      {switchSources && <div role="tablist" aria-label={t('sources')} className="flex h-8 items-center justify-center gap-4 text-xs text-muted-foreground">
        {sources.map(item => <button key={item.id} type="button" role="tab" aria-selected={item.id === source.id}
          className="cursor-pointer aria-selected:text-foreground" onClick={() => dispatch({ type: 'select-source', sourceId: item.id })}>{t(item.kind === 'browser' ? 'web' : 'computer')}</button>)}
      </div>}
      <div data-live-window-picture className="relative" style={{ width, height, pointerEvents: connected && enlarged && source.status === 'operating' ? 'auto' : 'none' }}>{source.picture}<LiveWindowDisconnected connected={connected} /></div>
      {!enlarged && <div className="pointer-events-none invisible absolute inset-0 opacity-0 group-hover:visible group-hover:opacity-100">
        <IconButton size="sm" aria-label={t('closeSmall')} className="pointer-events-auto absolute right-1 top-1 bg-background-1/70" onClick={() => dispatch({ type: 'close-small' })}><X /></IconButton>
        <IconButton size="lg" shape="pill" aria-label={t('enlarge')} className="pointer-events-auto absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-background-1/80 shadow-sm" onClick={() => dispatch({ type: 'enlarge' })}><Maximize2 /></IconButton>
      </div>}
    </section>}
  </div>;
}
