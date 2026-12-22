import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED, type ProjectionFrame, type ProjectionInput } from '@shared/extensions/projection-protocol';
import { ProjectionInputNotSent } from './projection-input-queue';
import { projectionClient } from './projection-client';
import type { ProjectionHost } from './projection-source';
import { installLocalTouchViewing } from './projection-local-touch';
import { installProjectionPresentation } from './projection-presentation-view';
type PendingProjectionText = { id: number; text: string; state: 'not-sent' | 'unconfirmed'; reason?: string };
export type ProjectionViewState = 'connecting' | 'live' | 'input-paused' | 'closed';

/** The shared picture/input surface. Its App owns surrounding chrome, target selection, and driver code. */
export async function mountProjection(host: ProjectionHost, root: HTMLElement, id: string, options: {
  state?(state: ProjectionViewState, reason?: string): void; error?(error: unknown): void;
  painted?(frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null): void;
  /** A host presentation can watch a thumbnail without admitting picture input. */
  interactive?: boolean;
  localTouchViewing?: boolean;
  contextMenu?(point: { x: number; y: number; windowX: number; windowY: number }): void;
  /** Shared host pictures can display App decorations; App pages may keep their own existing chrome. */
  decorations?: boolean;
  /** The page shows what an IME is composing as it changes (`composition` input), not only the committed text. */
  composition?: boolean;
} = {}) {
  const surface = document.createElement('div');
  surface.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none';
  // A session on another computer is watched the same way: its machine sends the pictures (projection-remote-host.ts).
  const image = document.createElement('img');
  image.alt = '';
  image.draggable = false;
  image.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;user-select:none';
  // A focus proxy lets the platform IME commit text normally, with no second input form.
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', 'Input');
  input.autocomplete = 'off';
  input.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;resize:none';
  surface.append(image, input);
  const presentation = options.decorations ? installProjectionPresentation(surface) : null;
  root.append(surface);
  let frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null = null;
  let ready = false;
  let interactive = options.interactive !== false;
  let frozen = false;
  let freezing: Promise<void> | undefined;
  surface.style.pointerEvents = interactive ? 'auto' : 'none';
  let nextText = 0;
  const observed = new WeakSet<Promise<unknown>>();
  const pendingText = new Map<number, PendingProjectionText>();
  let composing = false;
  let committed: string | null = null;
  let button: 'left' | 'middle' | 'right' = 'left';
  let client: Awaited<ReturnType<typeof projectionClient>> | undefined;
  let recoveryAttempts = 0;
  /**
   * @@@picture-pace - One picture per display frame. A picture is acknowledged when it is put in place, so the next one
   * travels and decodes while this one is being displayed; it then waits here for that display frame. Waiting two display
   * frames before each acknowledgement left the screen on every third frame at best (~22 pictures/s from a page painting
   * at ~50). A window that is not displayed gets no display frames, so it stops asking for pictures.
   */
  let displayFrame: Promise<void> = Promise.resolve();
  const lifetime = new AbortController();
  const pause = (error: unknown) => {
    ready = false;
    input.disabled = true;
    options.state?.('input-paused');
    options.error?.(error);
    if (recoveryAttempts++ < 3) void client?.reset().catch(options.error);
  };
  const reset = () => { if (ready) void client?.reset().catch(pause); };
  input.addEventListener('blur', reset);
  window.addEventListener('blur', reset, { signal: lifetime.signal });
  const send = (value: ProjectionInput) => {
    const text = value.kind === 'text' ? { id: ++nextText, text: value.text, state: 'not-sent' as const } : undefined;
    if (text) pendingText.set(text.id, text);
    if (!ready || !client || !interactive || frozen) return;
    const operation = client.input(value, () => { if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: 'unconfirmed' }); });
    if (observed.has(operation)) return;
    observed.add(operation);
    void operation.then(result => {
      if (result.status === 'applied') { if (text) pendingText.delete(text.id); return; }
      if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: result.status === 'rejected' ? 'not-sent' : 'unconfirmed', reason: result.reason });
      if (result.status === 'unknown') pause(new Error(result.reason));
      else options.error?.(new Error(result.reason));
    }, (error: unknown) => {
      if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: error instanceof ProjectionInputNotSent ? 'not-sent' : 'unconfirmed', reason: error instanceof ProjectionInputNotSent ? PROJECTION_NOT_SENT : PROJECTION_UNCONFIRMED });
      if (error instanceof ProjectionInputNotSent) options.error?.(error);
      else pause(error);
    });
  };
  const modifiers = (event: MouseEvent | KeyboardEvent) => [
    ...(event.altKey ? ['alt' as const] : []), ...(event.ctrlKey ? ['control' as const] : []),
    ...(event.metaKey ? ['meta' as const] : []), ...(event.shiftKey ? ['shift' as const] : []),
  ];
  const point = (event: MouseEvent, clamp = false) => {
    if (!frame || !ready || !interactive || frozen) return null;
    const box = image.getBoundingClientRect();
    const ratio = frame.width / frame.height;
    const width = Math.min(box.width, box.height * ratio);
    const height = width / ratio;
    if (width <= 0 || height <= 0) return null;
    const x = (event.clientX - box.left - (box.width - width) / 2) / width;
    const y = (event.clientY - box.top - (box.height - height) / 2) / height;
    if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  };
  if (options.localTouchViewing) installLocalTouchViewing(surface, {
    point: event => point(event), send, focus: () => input.focus({ preventScroll: true }), signal: lifetime.signal,
  });
  surface.addEventListener('pointerdown', event => {
    if (options.localTouchViewing && event.pointerType === 'touch') return;
    const at = point(event);
    if (!at || event.button > 2) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    button = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left';
    surface.setPointerCapture(event.pointerId);
    send({ kind: 'pointer', action: 'down', button, ...at, modifiers: modifiers(event) });
  });
  surface.addEventListener('pointermove', event => {
    if (options.localTouchViewing && event.pointerType === 'touch') return;
    const at = point(event, surface.hasPointerCapture(event.pointerId));
    if (at) send({ kind: 'pointer', action: 'move', button, ...at, modifiers: modifiers(event) });
  });
  surface.addEventListener('pointerup', event => {
    if (options.localTouchViewing && event.pointerType === 'touch') return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: modifiers(event) });
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
  });
  surface.addEventListener('pointercancel', event => {
    if (options.localTouchViewing && event.pointerType === 'touch') return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: modifiers(event) });
  });
  surface.addEventListener('contextmenu', event => {
    event.preventDefault();
    const at = options.contextMenu && point(event);
    if (at) options.contextMenu?.({ ...at, windowX: event.clientX, windowY: event.clientY });
  });
  surface.addEventListener('wheel', event => {
    const at = point(event);
    if (!at) return;
    event.preventDefault();
    send({ kind: 'wheel', ...at, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifiers(event) });
  }, { passive: false });
  input.addEventListener('compositionstart', () => { composing = true; });
  if (options.composition) input.addEventListener('compositionupdate', event => {
    send({ kind: 'composition', text: event.data, cursor: event.data.length });
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    committed = input.value;
    if (committed) send({ kind: 'text', text: committed, source: 'ime' });
    else if (options.composition) send({ kind: 'composition', text: '', cursor: 0 });
    input.value = '';
    setTimeout(() => { committed = null; }, 0);
  });
  input.addEventListener('input', () => {
    if (composing) return;
    if (committed && input.value === committed) { committed = null; input.value = ''; return; }
    if (input.value) send({ kind: 'text', text: input.value, source: 'typing' });
    input.value = '';
  });
  input.addEventListener('paste', event => {
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    if (text) send({ kind: 'text', text, source: 'paste' });
    input.value = '';
  });
  for (const [eventName, action] of [['keydown', 'down'], ['keyup', 'up']] as const) {
    input.addEventListener(eventName, event => {
      if (event.isComposing || composing || event.key === 'Process' || event.key === 'Dead' || event.getModifierState('AltGraph')) return;
      // The local paste event carries the committed text; forwarding the shortcut would paste it twice.
      if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') || (event.shiftKey && event.key === 'Insert')) return;
      // Printable characters come from input/composition, so Chinese input and paste are never typed twice.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
      event.preventDefault();
      send({ kind: 'key', action, key: event.key, modifiers: modifiers(event) });
    });
  }
  try {
    const changed = (state: 'connecting' | 'live' | 'closed', reason?: string) => {
      ready = state === 'live'; input.disabled = !ready || !interactive || frozen; options.state?.(state, reason);
    };
    const painted = (next: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null) => {
      frame = next; if (next) recoveryAttempts = 0; options.painted?.(next);
    };
    client = await projectionClient(host, id, {
      paint: async (next, current) => {
        const decoded = new Image();
        decoded.src = `data:${next.mime};base64,${next.data}`;
        await decoded.decode();
        await displayFrame;
        if (!current()) return;
        image.src = decoded.src;
        displayFrame = new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      },
      painted,
      presentation: value => presentation?.update(value),
      state: changed,
      error: pause,
    });
  } catch (error) { lifetime.abort(); presentation?.close(); surface.remove(); throw error; }
  const freeze = () => {
    if (freezing) return freezing;
    frozen = true; interactive = false; ready = false; input.disabled = true; surface.style.pointerEvents = 'none';
    lifetime.abort();
    // Closing the watch releases held input. Keep its last decoded picture until the presentation is closed.
    freezing = Promise.resolve(client.close());
    return freezing;
  };
  return Object.freeze({
    pendingText: () => [...pendingText.values()].map(entry => ({ ...entry })),
    discardPendingText: (id: number) => pendingText.delete(id),
    setInteractive(value: boolean) {
      if (frozen || interactive === value) return;
      interactive = value; input.disabled = !ready || !interactive; surface.style.pointerEvents = value ? 'auto' : 'none';
      if (!value) { input.blur(); reset(); }
    },
    freeze,
    close: async () => {
      try { await freeze(); }
      finally { presentation?.close(); surface.remove(); }
    },
  });
}
