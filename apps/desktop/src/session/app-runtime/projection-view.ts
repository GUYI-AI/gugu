import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED, type ProjectionFrame, type ProjectionInput } from '@shared/extensions/projection-protocol';
import { ProjectionInputNotSent } from './projection-input-queue';
import { projectionClient } from './projection-client';
import type { ProjectionHost } from './projection-source';
import { installLocalTouchViewing } from './projection-local-touch';
import { installProjectionPresentation } from './projection-presentation-view';
export type PendingProjectionText = { id: number; text: string; state: 'not-sent' | 'unconfirmed'; reason?: string };
export type ProjectionViewState = 'connecting' | 'live' | 'input-paused' | 'closed';

type PaintedFrame = Pick<ProjectionFrame, 'sequence' | 'width' | 'height'>;
type ProjectionClient = Awaited<ReturnType<typeof projectionClient>>;
type ProjectionViewOptions = {
  state?(state: ProjectionViewState, reason?: string): void; error?(error: unknown): void;
  painted?(frame: PaintedFrame | null): void;
  /** A host presentation can watch a thumbnail without admitting picture input. */
  interactive?: boolean;
  localTouchViewing?: boolean;
  /** Shared host pictures can display App decorations; App pages may keep their own existing chrome. */
  decorations?: boolean;
};

type ProjectionViewSession = {
  frame: PaintedFrame | null;
  ready: boolean;
  interactive: boolean;
  frozen: boolean;
  client?: ProjectionClient;
  recoveryAttempts: number;
};

function createProjectionElements(root: HTMLElement, options: ProjectionViewOptions) {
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
  return { surface, image, input, presentation };
}

function createProjectionRecovery(state: ProjectionViewSession, input: HTMLTextAreaElement, options: ProjectionViewOptions) {
  const pause = (error: unknown) => {
    state.ready = false;
    input.disabled = true;
    options.state?.('input-paused');
    options.error?.(error);
    if (state.recoveryAttempts++ < 3) void state.client?.reset().catch(options.error);
  };
  const reset = () => { if (state.ready) void state.client?.reset().catch(pause); };
  return { pause, reset };
}

function observeProjectionInput(
  operation: ReturnType<ProjectionClient['input']>,
  text: PendingProjectionText | undefined,
  pendingText: Map<number, PendingProjectionText>,
  options: ProjectionViewOptions,
  pause: (error: unknown) => void,
): void {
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
}

function createProjectionInput(state: ProjectionViewSession, options: ProjectionViewOptions, pause: (error: unknown) => void) {
  let nextText = 0;
  const observed = new WeakSet<Promise<unknown>>();
  const pendingText = new Map<number, PendingProjectionText>();
  const send = (value: ProjectionInput) => {
    const text = value.kind === 'text' ? { id: ++nextText, text: value.text, state: 'not-sent' as const } : undefined;
    if (text) pendingText.set(text.id, text);
    const { ready, client, interactive, frozen } = state;
    if (!ready || !client || !interactive || frozen) return;
    const operation = client.input(value, () => { if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: 'unconfirmed' }); });
    if (observed.has(operation)) return;
    observed.add(operation);
    observeProjectionInput(operation, text, pendingText, options, pause);
  };
  return { send, pendingText };
}

function projectionModifiers(event: MouseEvent | KeyboardEvent) {
  return [
    ...(event.altKey ? ['alt' as const] : []), ...(event.ctrlKey ? ['control' as const] : []),
    ...(event.metaKey ? ['meta' as const] : []), ...(event.shiftKey ? ['shift' as const] : []),
  ];
}

function projectionPoint(state: ProjectionViewSession, image: HTMLImageElement, event: MouseEvent, clamp: boolean) {
  const { frame, ready, interactive, frozen } = state;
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
}

function installProjectionPointerInput(
  { surface, input }: ReturnType<typeof createProjectionElements>,
  options: ProjectionViewOptions,
  point: (event: MouseEvent, clamp?: boolean) => { x: number; y: number } | null,
  send: (value: ProjectionInput) => void,
  signal: AbortSignal,
): void {
  let button: 'left' | 'middle' | 'right' = 'left';
  const viewingLocally = (event: PointerEvent) => options.localTouchViewing && event.pointerType === 'touch';
  if (options.localTouchViewing) installLocalTouchViewing(surface, {
    point: event => point(event), send, focus: () => input.focus({ preventScroll: true }), signal,
  });
  surface.addEventListener('pointerdown', event => {
    if (viewingLocally(event)) return;
    const at = point(event);
    if (!at || event.button > 2) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    button = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left';
    surface.setPointerCapture(event.pointerId);
    send({ kind: 'pointer', action: 'down', button, ...at, modifiers: projectionModifiers(event) });
  });
  surface.addEventListener('pointermove', event => {
    if (viewingLocally(event)) return;
    const at = point(event, surface.hasPointerCapture(event.pointerId));
    if (at) send({ kind: 'pointer', action: 'move', button, ...at, modifiers: projectionModifiers(event) });
  });
  surface.addEventListener('pointerup', event => {
    if (viewingLocally(event)) return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: projectionModifiers(event) });
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
  });
  surface.addEventListener('pointercancel', event => {
    if (viewingLocally(event)) return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: projectionModifiers(event) });
  });
  surface.addEventListener('contextmenu', event => event.preventDefault());
  surface.addEventListener('wheel', event => {
    const at = point(event);
    if (!at) return;
    event.preventDefault();
    send({ kind: 'wheel', ...at, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: projectionModifiers(event) });
  }, { passive: false });
}

function forwardsProjectionKey(event: KeyboardEvent, composing: boolean): boolean {
  if (event.isComposing || composing || event.key === 'Process' || event.key === 'Dead' || event.getModifierState('AltGraph')) return false;
  // The local paste event carries the committed text; forwarding the shortcut would paste it twice.
  if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') || (event.shiftKey && event.key === 'Insert')) return false;
  // Printable characters come from input/composition, so Chinese input and paste are never typed twice.
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return false;
  return true;
}

function installProjectionKeyboardInput(input: HTMLTextAreaElement, send: (value: ProjectionInput) => void): void {
  let composing = false;
  let committed: string | null = null;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => {
    composing = false;
    committed = input.value;
    if (committed) send({ kind: 'text', text: committed, source: 'ime' });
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
      if (!forwardsProjectionKey(event, composing)) return;
      event.preventDefault();
      send({ kind: 'key', action, key: event.key, modifiers: projectionModifiers(event) });
    });
  }
}

async function paintProjectionFrame(image: HTMLImageElement, next: ProjectionFrame, current: () => boolean): Promise<void> {
  const decoded = new Image();
  decoded.src = `data:${next.mime};base64,${next.data}`;
  await decoded.decode();
  if (!current()) return;
  image.src = decoded.src;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function createProjectionViewHandle(
  { surface, input, presentation }: ReturnType<typeof createProjectionElements>,
  state: ProjectionViewSession,
  lifetime: AbortController,
  pendingText: Map<number, PendingProjectionText>,
  reset: () => void,
) {
  let freezing: Promise<void> | undefined;
  const freeze = () => {
    if (freezing) return freezing;
    state.frozen = true;
    state.interactive = false;
    state.ready = false;
    input.disabled = true;
    surface.style.pointerEvents = 'none';
    lifetime.abort();
    // Closing the watch releases held input. Keep its last decoded picture until the presentation is closed.
    freezing = Promise.resolve(state.client?.close());
    return freezing;
  };
  return Object.freeze({
    pendingText: () => [...pendingText.values()].map(entry => ({ ...entry })),
    discardPendingText: (id: number) => pendingText.delete(id),
    setInteractive(value: boolean) {
      if (state.frozen || state.interactive === value) return;
      state.interactive = value;
      input.disabled = !state.ready || !state.interactive;
      surface.style.pointerEvents = value ? 'auto' : 'none';
      if (!value) { input.blur(); reset(); }
    },
    freeze,
    close: async () => {
      try { await freeze(); }
      finally { presentation?.close(); surface.remove(); }
    },
  });
}

/** The shared picture/input surface. Its App owns surrounding chrome, target selection, and driver code. */
export async function mountProjection(host: ProjectionHost, root: HTMLElement, id: string, options: ProjectionViewOptions = {}) {
  const elements = createProjectionElements(root, options);
  const { surface, image, input, presentation } = elements;
  const state: ProjectionViewSession = {
    frame: null, ready: false, interactive: options.interactive !== false, frozen: false, recoveryAttempts: 0,
  };
  surface.style.pointerEvents = state.interactive ? 'auto' : 'none';
  const lifetime = new AbortController();
  const { pause, reset } = createProjectionRecovery(state, input, options);
  input.addEventListener('blur', reset);
  window.addEventListener('blur', reset, { signal: lifetime.signal });
  const { send, pendingText } = createProjectionInput(state, options, pause);
  const point = (event: MouseEvent, clamp = false) => projectionPoint(state, image, event, clamp);
  installProjectionPointerInput(elements, options, point, send, lifetime.signal);
  installProjectionKeyboardInput(input, send);
  try {
    state.client = await projectionClient(host, id, {
      paint: (next, current) => paintProjectionFrame(image, next, current),
      painted: (next) => {
        state.frame = next;
        if (next) state.recoveryAttempts = 0;
        options.painted?.(next);
      },
      presentation: value => presentation?.update(value),
      state: (status, reason) => {
        state.ready = status === 'live';
        input.disabled = !state.ready || !state.interactive || state.frozen;
        options.state?.(status, reason);
      },
      error: pause,
    });
  } catch (error) { lifetime.abort(); presentation?.close(); surface.remove(); throw error; }
  return createProjectionViewHandle(elements, state, lifetime, pendingText, reset);
}
