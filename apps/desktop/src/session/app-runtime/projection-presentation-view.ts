import type { ProjectionAction, ProjectionPageAction, ProjectionPresentation } from '@shared/extensions/projection-presentation';

export type ProjectionPageCaption = (page: ProjectionPageAction, phase: 'running' | 'done') => string;

/** A passive layer on the existing picture node; it never handles input or opens another watch. */
export function installProjectionPresentation(surface: HTMLElement, pageCaption: ProjectionPageCaption) {
  const captionOf = (action: ProjectionAction) => 'page' in action ? pageCaption(action.page, action.phase) : action.label;
  const layer = document.createElement('div');
  layer.dataset.projectionPresentation = '';
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  const target = document.createElement('div'), action = document.createElement('div'), cursor = document.createElement('div');
  target.dataset.projectionTarget = ''; action.dataset.projectionAction = ''; cursor.dataset.projectionCursor = '';
  // Dark over any page in either theme, as the live window's own buttons.
  const caption = 'box-sizing:border-box;position:absolute;left:8px;max-width:calc(100% - 16px);height:20px;padding:0 8px;border-radius:var(--radius-capsule);background:var(--bg-on-picture);color:var(--color-white);font:var(--font-caption)/20px var(--font-family-system);white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  target.style.cssText = `${caption};top:8px`;
  action.style.cssText = `${caption};bottom:8px`;
  const running = document.createElement('span');
  running.style.cssText = 'display:inline-block;width:6px;height:6px;margin-right:5px;border-radius:50%;vertical-align:1px;background:currentColor';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let pulse: Animation | undefined;
  const stopPulse = () => { pulse?.cancel(); pulse = undefined; };
  cursor.style.cssText = 'position:absolute;width:16px;height:20px;transform:translate(-2px,-1px)';
  // An inert local shape, never App-provided SVG or HTML.
  cursor.innerHTML = '<svg viewBox="0 0 16 20" width="16" height="20" aria-hidden="true"><path d="M2 1v15l4-4 3 6 3-1-3-6h6Z" fill="var(--bg)" stroke="var(--fg)" stroke-width="1.5"/></svg>';
  layer.append(target, action, cursor); surface.append(layer);
  let current: ProjectionPresentation | null = null, clicked = '';
  const render = () => {
    // A detached Web Animation keeps ticking on the document timeline after its node is removed.
    const active = current?.action?.phase === 'running';
    if (!active || reducedMotion.matches) stopPulse();
    layer.hidden = !current;
    if (!current) return;
    target.hidden = !current.targetLabel;
    target.textContent = current.targetLabel ?? '';
    action.hidden = !current.action;
    action.replaceChildren(...active ? [running] : [], current.action ? captionOf(current.action) : '');
    if (active && !reducedMotion.matches && !pulse) {
      pulse = running.animate([{ opacity: 1 }, { opacity: .35 }], { duration: 1200, easing: 'ease-in-out', direction: 'alternate', iterations: Infinity });
    }
    if (current.action) action.dataset.phase = current.action.phase; else delete action.dataset.phase;
    cursor.hidden = !current.cursor;
    if (!current.cursor) return;
    // Its own layout size: a viewer's zoom scales the layer with the picture.
    const { width, height } = current.frame, box = { width: surface.clientWidth, height: surface.clientHeight };
    const scale = Math.min(box.width / width, box.height / height);
    cursor.style.left = `${(box.width - width * scale) / 2 + current.cursor.x * scale}px`;
    cursor.style.top = `${(box.height - height * scale) / 2 + current.cursor.y * scale}px`;
    if (current.cursor.click && current.cursor.click !== clicked) {
      clicked = current.cursor.click;
      cursor.animate([{ opacity: 1 }, { opacity: .25 }, { opacity: 1 }], { duration: 220 });
    }
  };
  const observer = new ResizeObserver(render); observer.observe(surface); render();
  return {
    update(value: ProjectionPresentation | null) { current = value; render(); },
    close() { observer.disconnect(); stopPulse(); layer.remove(); },
  };
}
