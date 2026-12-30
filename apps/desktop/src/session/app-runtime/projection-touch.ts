import type { ProjectionInput } from '@shared/extensions/projection-protocol';

/** How far a viewer has zoomed into a picture and moved over it. Its own, never the page's. */
export type ProjectionZoom = { scale: number; x: number; y: number };

const SLOP = 8, LONG_PRESS = 500, MOST = 4;

/**
 * @@@picture-touch - Fingers on a watched picture. Two zoom and move the picture, here only. One taps as a click and, on a
 * picture zoomed in, moves it; on a web page it also scrolls (what is left once the picture is at its edge). There a finger
 * held still until it buzzes is a mouse button: moved, it drags; lifted where it is, it right-clicks. A finger that was not
 * held drags nothing, so nothing is selected by looking around.
 */
export function installPictureTouch(surface: HTMLElement, options: {
  web: boolean;
  /** What zoom is put on. */
  stage: HTMLElement;
  zoom: ProjectionZoom;
  /** Where on the picture, as fractions of it; `clamp` brings a place beside it to its edge. */
  point(at: { clientX: number; clientY: number }, clamp?: boolean): { x: number; y: number } | null;
  /** Page pixels in one screen pixel of the picture as it is shown now. */
  pagePixels(): number;
  /** A press is about to reach the page from here. */
  press(at: { clientX: number; clientY: number }): void;
  click(button: 'left' | 'right', at: { clientX: number; clientY: number; timeStamp: number }, point: { x: number; y: number }): void;
  send(input: ProjectionInput): void;
  signal: AbortSignal;
}) {
  const { zoom } = options;
  const fingers = new Map<number, { x: number; y: number }>();
  /**
   * One finger's press while it is the only one: where it began, whether it has moved, whether it was held, and where the
   * button it holds down over there is now.
   */
  let single: { id: number; x: number; y: number; point: { x: number; y: number }; moved: boolean; held: boolean;
    drag?: { x: number; y: number }; timer?: ReturnType<typeof setTimeout> } | null = null;
  let pinch: { distance: number; scale: number; x: number; y: number } | null = null;

  const show = () => {
    const { width, height } = surface.getBoundingClientRect();
    const most = (side: number) => (zoom.scale - 1) * side / 2;
    zoom.x = Math.max(-most(width), Math.min(most(width), zoom.x));
    zoom.y = Math.max(-most(height), Math.min(most(height), zoom.y));
    options.stage.style.transform = zoom.scale === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
  };
  /** The two fingers, from the middle of the surface. */
  const pair = () => {
    const [a, b] = [...fingers.values()], box = surface.getBoundingClientRect();
    return { distance: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)),
      x: (a!.x + b!.x) / 2 - box.left - box.width / 2, y: (a!.y + b!.y) / 2 - box.top - box.height / 2 };
  };
  const drop = () => {
    clearTimeout(single?.timer);
    if (single?.drag) options.send({ kind: 'pointer', action: 'up', button: 'left', ...single.drag });
    single = null;
  };
  const clear = () => { drop(); fingers.clear(); pinch = null; };
  show();

  surface.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    const point = options.point(event);
    if (point) event.preventDefault();
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    drop();
    if (fingers.size === 2) {
      const now = pair();
      // The point of the picture between the fingers stays between them.
      pinch = { distance: now.distance, scale: zoom.scale, x: (now.x - zoom.x) / zoom.scale, y: (now.y - zoom.y) / zoom.scale };
    }
    if (fingers.size !== 1 || !point) return;
    const press = single = { id: event.pointerId, x: event.clientX, y: event.clientY, point, moved: false, held: false } as NonNullable<typeof single>;
    if (options.web) press.timer = setTimeout(() => {
      press.held = true;
      navigator.vibrate?.(10);
    }, LONG_PRESS);
  }, { signal: options.signal });

  window.addEventListener('pointermove', event => {
    const last = fingers.get(event.pointerId);
    if (!last) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.size === 2 && pinch) {
      const now = pair();
      zoom.scale = Math.max(1, Math.min(MOST, pinch.scale * now.distance / pinch.distance));
      zoom.x = now.x - zoom.scale * pinch.x;
      zoom.y = now.y - zoom.scale * pinch.y;
      show();
      return;
    }
    if (single?.id !== event.pointerId) return;
    const still = !single.moved && Math.hypot(event.clientX - single.x, event.clientY - single.y) <= SLOP;
    if (single.held) {
      const at = options.point(event, true);
      if (!at || (!single.drag && still)) return;
      if (!single.drag) {
        options.press({ clientX: single.x, clientY: single.y });
        options.send({ kind: 'pointer', action: 'down', button: 'left', ...single.point });
      }
      options.send({ kind: 'pointer', action: 'move', button: 'left', ...at });
      single.drag = at;
      return;
    }
    let dx = event.clientX - last.x, dy = event.clientY - last.y;
    if (!single.moved) {
      if (still) { fingers.set(event.pointerId, last); return; }
      single.moved = true;
      clearTimeout(single.timer);
    }
    const from = { x: zoom.x, y: zoom.y };
    zoom.x += dx; zoom.y += dy;
    show();
    dx -= zoom.x - from.x; dy -= zoom.y - from.y;
    if (!options.web || (!dx && !dy)) return;
    const pixels = options.pagePixels(), wheel = (delta: number) => Math.max(-10_000, Math.min(10_000, -delta * pixels)) || 0;
    options.send({ kind: 'wheel', ...single.point, deltaX: wheel(dx), deltaY: wheel(dy) });
  }, { capture: true, signal: options.signal });

  window.addEventListener('pointerup', event => {
    if (!fingers.delete(event.pointerId)) return;
    if (fingers.size < 2) pinch = null;
    if (single?.id !== event.pointerId) return;
    const press = single;
    if (press.drag) press.drag = options.point(event, true) ?? press.drag;
    drop();
    if (press.drag || press.moved) return;
    if (press.held) {
      options.click('right', { clientX: press.x, clientY: press.y, timeStamp: event.timeStamp }, press.point);
      return;
    }
    const point = Math.hypot(event.clientX - press.x, event.clientY - press.y) <= SLOP ? options.point(event) : null;
    if (point) options.click('left', event, point);
  }, { capture: true, signal: options.signal });
  window.addEventListener('pointercancel', event => {
    if (!fingers.delete(event.pointerId)) return;
    if (fingers.size < 2) pinch = null;
    drop();
  }, { capture: true, signal: options.signal });
  window.addEventListener('blur', clear, { signal: options.signal });
  options.signal.addEventListener('abort', drop, { once: true });
}
