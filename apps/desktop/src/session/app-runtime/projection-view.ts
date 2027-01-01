import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED, type ProjectionFrame, type ProjectionInput } from '@shared/extensions/projection-protocol';
import { browserPageInputRefusal } from '@shared/browser-page-feedback';
import { projectionClient, ProjectionInputNotSent } from './projection-client';
import type { ProjectionHost } from './projection-source';
import { installPictureTouch, type ProjectionZoom } from './projection-touch';
import { installProjectionAsk } from './projection-ask-view';
import { pictureDecoder } from './projection-picture';
import { installProjectionPresentation, type ProjectionPageCaption } from './projection-presentation-view';
type PendingProjectionText = { id: number; text: string; state: 'not-sent' | 'unconfirmed'; reason?: string };
export type ProjectionViewState = 'connecting' | 'live' | 'input-paused' | 'closed';
/** Heard on the element a projection is mounted in, each time its canvas shows another picture. */
export const PROJECTION_PAINTED = 'projection-painted';

/** The shared picture/input surface. Its App owns surrounding chrome, target selection, and driver code. */
export async function mountProjection(host: ProjectionHost, root: HTMLElement, id: string, options: {
  state?(state: ProjectionViewState, reason?: string): void; error?(error: unknown): void;
  painted?(frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null): void;
  /** A host presentation can watch a thumbnail without admitting picture input. */
  interactive?: boolean;
  /**
   * How fingers act on the picture: on a web page they scroll and zoom as in a phone's browser, on a computer's screen
   * they look around it. Left out, a finger is a mouse, for pictures an App takes input from.
   */
  touch?: 'page' | 'screen';
  /** The zoom it opens with and keeps up to date, for a host that shows the same picture again. */
  zoom?: ProjectionZoom;
  /** A key that is this viewer's own action (a browser's back or reload) rather than the page's: what it does. */
  shortcut?(event: KeyboardEvent): (() => void) | null;
  /** Shared host pictures can display decorations, with the host's page actions written by this in the viewer's language;
   * App pages may keep their own existing chrome. */
  decorations?: ProjectionPageCaption;
} = {}) {
  const surface = document.createElement('div');
  surface.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none';
  // A session on another computer is watched the same way: its machine sends the pictures (projection-remote-host.ts).
  const image = document.createElement('canvas');
  image.setAttribute('role', 'img');
  image.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;user-select:none';
  /**
   * @@@picture-keeps-keyboard - A focus proxy lets the platform IME commit text normally, with no second input form. It is
   * disabled only while the host shows the picture to be watched: a picture that takes input keeps the keyboard through
   * every connection state and failed input, and says on itself what did not arrive.
   */
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', 'Input');
  input.autocomplete = 'off';
  input.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;resize:none';
  // Why the last input did not reach the page, said on the picture it was meant for.
  const notice = document.createElement('div');
  notice.setAttribute('role', 'alert');
  notice.dataset.projectionNotice = '';
  notice.hidden = true;
  notice.style.cssText = 'box-sizing:border-box;position:absolute;z-index:1;left:8px;bottom:36px;max-width:calc(100% - 16px);padding:4px 8px;border-radius:var(--radius-capsule, 10px);background:var(--bg-on-picture, CanvasText);color:var(--color-white, Canvas);font:var(--font-caption, 12px)/1.4 var(--font-family-system, system-ui);pointer-events:none';
  // What a viewer's zoom moves: the picture and what is drawn on it, not what is said over it.
  const stage = document.createElement('div');
  stage.style.cssText = 'position:absolute;inset:0';
  stage.append(image);
  surface.append(stage, input, notice);
  const presentation = options.decorations ? installProjectionPresentation(stage, options.decorations) : null;
  root.append(surface);
  let frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null = null;
  let ready = false;
  let interactive = options.interactive !== false;
  input.disabled = !interactive;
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
  const pictures = pictureDecoder();
  const lifetime = new AbortController();
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const tellOnPicture = (words: string | null) => {
    clearTimeout(noticeTimer);
    notice.hidden = !words;
    if (!words) return;
    notice.textContent = words;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 6_000);
  };
  const say = (why: Parameters<typeof browserPageInputRefusal>[1] | null) =>
    tellOnPicture(why && browserPageInputRefusal(document.documentElement.lang || navigator.language, why));
  let pressed = { x: 0, y: 0 };
  const asks = installProjectionAsk(surface, {
    answer: (id, choice) => { void client?.answer(id, choice).catch(options.error); },
    pressed: () => pressed,
    copyPicture: () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
      const png = new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('No picture')), 'image/png'));
      void navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).catch(options.error);
    },
    tell: tellOnPicture,
    report: error => options.error?.(error),
  });
  const pause = (error: unknown) => {
    ready = false;
    options.state?.('input-paused');
    options.error?.(error);
    if (recoveryAttempts++ < 3) void client?.reset().catch(options.error);
    else options.state?.('closed', error instanceof Error ? error.message : String(error));
  };
  // Losing the focus, or the whole screen, hands the source back with whatever keys and buttons were down there.
  const letGo = () => { void client?.release().catch(pause); };
  input.addEventListener('blur', letGo);
  window.addEventListener('blur', letGo, { signal: lifetime.signal });
  // A phone put away or a tab left fires neither blur.
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); }, { signal: lifetime.signal });
  window.addEventListener('pagehide', letGo, { signal: lifetime.signal });
  const send = (value: ProjectionInput) => {
    const text = value.kind === 'text' ? { id: ++nextText, text: value.text, state: 'not-sent' as const } : undefined;
    if (text) pendingText.set(text.id, text);
    // What the person waits to see arrive; a moving pointer and a released key or button are not.
    const meant = value.kind === 'text' || value.kind === 'wheel' || ((value.kind === 'key' || value.kind === 'pointer') && value.action === 'down');
    const tell = (why: Parameters<typeof say>[0]) => { if (meant) say(why); };
    if (!ready || !client || !interactive || frozen) { tell('notSent'); return; }
    const operation = client.input(value, () => { if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: 'unconfirmed' }); });
    if (observed.has(operation)) return;
    observed.add(operation);
    void operation.then(result => {
      if (result.status === 'applied') { if (text) pendingText.delete(text.id); tell(null); return; }
      tell(result.status === 'unknown' ? 'unconfirmed' : 'notSent');
      if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: result.status === 'rejected' ? 'not-sent' : 'unconfirmed', reason: result.reason });
      if (result.status === 'unknown') pause(new Error(result.reason));
      else options.error?.(new Error(result.reason));
    }, (error: unknown) => {
      if (text && pendingText.has(text.id)) pendingText.set(text.id, { ...text, state: error instanceof ProjectionInputNotSent ? 'not-sent' : 'unconfirmed', reason: error instanceof ProjectionInputNotSent ? PROJECTION_NOT_SENT : PROJECTION_UNCONFIRMED });
      tell(error instanceof ProjectionInputNotSent ? 'notSent' : 'unconfirmed');
      if (error instanceof ProjectionInputNotSent) options.error?.(error);
      else pause(error);
    });
  };
  const modifiers = (event: MouseEvent | KeyboardEvent) => [
    ...(event.altKey ? ['alt' as const] : []), ...(event.ctrlKey ? ['control' as const] : []),
    ...(event.metaKey ? ['meta' as const] : []), ...(event.shiftKey ? ['shift' as const] : []),
  ];
  const point = (event: { clientX: number; clientY: number }, clamp = false) => {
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
  let last = { button: '', x: 0, y: 0, time: -Infinity, clicks: 0 };
  // A press soon after one in the same place is a double click, then a triple one: the page is told, as by its own mouse.
  const clicksAt = (which: string, event: { clientX: number; clientY: number; timeStamp: number }, apart: number) => {
    const again = which === last.button && event.timeStamp - last.time < 500 && Math.hypot(event.clientX - last.x, event.clientY - last.y) <= apart;
    last = { button: which, x: event.clientX, y: event.clientY, time: event.timeStamp, clicks: again ? last.clicks % 3 + 1 : 1 };
  };
  const clicks = () => last.clicks > 1 ? { clicks: last.clicks as 2 | 3 } : {};
  const markPressed = (event: { clientX: number; clientY: number }) => {
    const around = surface.getBoundingClientRect();
    pressed = { x: event.clientX - around.left, y: event.clientY - around.top };
  };
  /** Page pixels in one screen pixel of the picture as it is shown now. */
  const pagePixels = () => {
    const box = image.getBoundingClientRect();
    return frame ? Math.max(frame.width / box.width, frame.height / box.height) : 1;
  };
  /** A finger's press is a press to type there, like a mouse's. */
  const fingerPress = (event: { clientX: number; clientY: number }) => { markPressed(event); input.focus({ preventScroll: true }); };
  if (options.touch) installPictureTouch(surface, {
    web: options.touch === 'page', stage, zoom: options.zoom ?? { scale: 1, x: 0, y: 0 }, point, send, signal: lifetime.signal,
    pagePixels,
    press: fingerPress,
    click: (which, event, at) => {
      fingerPress(event);
      // Fingers land further apart than a mouse does.
      clicksAt(which, event, 24);
      send({ kind: 'pointer', action: 'down', button: which, ...at, ...clicks() });
      send({ kind: 'pointer', action: 'up', button: which, ...at, ...clicks() });
    },
  });
  const byTouch = (event: PointerEvent) => !!options.touch && event.pointerType === 'touch';
  surface.addEventListener('pointerdown', event => {
    if (byTouch(event)) return;
    // A press on the picture is a press to type there, whether or not it can be sent now: the keyboard stays with it.
    event.preventDefault();
    if (!interactive || event.button > 2) return;
    markPressed(event);
    input.focus({ preventScroll: true });
    const at = point(event);
    if (!at) { if (!ready || frozen) say('notSent'); return; }
    button = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left';
    surface.setPointerCapture(event.pointerId);
    clicksAt(button, event, 5);
    send({ kind: 'pointer', action: 'down', button, ...at, modifiers: modifiers(event), ...clicks() });
  });
  surface.addEventListener('pointermove', event => {
    if (byTouch(event)) return;
    const at = point(event, surface.hasPointerCapture(event.pointerId));
    if (at) send({ kind: 'pointer', action: 'move', button, ...at, modifiers: modifiers(event) });
  });
  surface.addEventListener('pointerup', event => {
    if (byTouch(event)) return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: modifiers(event), ...clicks() });
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
  });
  surface.addEventListener('pointercancel', event => {
    if (byTouch(event)) return;
    const at = point(event, true);
    if (at) send({ kind: 'pointer', action: 'up', button, ...at, modifiers: modifiers(event) });
  });
  surface.addEventListener('contextmenu', event => event.preventDefault());
  surface.addEventListener('wheel', event => {
    const at = point(event);
    if (!at) return;
    event.preventDefault();
    // A web page's scroll is told in the page's own pixels: what is on the picture moves as far as the wheel was turned.
    const scale = options.touch === 'page' ? pagePixels() : 1;
    const turned = (delta: number) => Math.max(-10_000, Math.min(10_000, delta * scale));
    send({ kind: 'wheel', ...at, deltaX: turned(event.deltaX), deltaY: turned(event.deltaY), modifiers: modifiers(event) });
  }, { passive: false });
  input.addEventListener('compositionstart', () => {
    composing = true;
    // Not reported here: should it fail, the composed text is refused and says so.
    if (ready && interactive && !frozen) void client?.compose().catch(() => undefined);
  });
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
  /** A key that answers what the page asked, or is this viewer's own shortcut, goes no further. */
  const takenHere = (event: KeyboardEvent, action: 'down' | 'up') => {
    if (action === 'down' && asks.key(event)) return true;
    const own = options.shortcut?.(event);
    if (own && action === 'down' && !event.repeat) own();
    return !!own;
  };
  for (const [eventName, action] of [['keydown', 'down'], ['keyup', 'up']] as const) {
    input.addEventListener(eventName, event => {
      if (event.isComposing || composing || event.key === 'Process' || event.key === 'Dead' || event.getModifierState('AltGraph')) return;
      if (takenHere(event, action)) { event.preventDefault(); return; }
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
      ready = state === 'live'; options.state?.(state, reason);
    };
    const painted = (next: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null) => {
      frame = next; if (next) recoveryAttempts = 0; options.painted?.(next);
    };
    client = await projectionClient(host, id, {
      paint: async (next, current) => {
        const picture = await pictures.decode(next);
        await displayFrame;
        if (current()) {
          const width = picture instanceof HTMLImageElement ? picture.naturalWidth : picture.displayWidth;
          const height = picture instanceof HTMLImageElement ? picture.naturalHeight : picture.displayHeight;
          // Setting a canvas's size clears it: only when the picture's does change.
          if (image.width !== width || image.height !== height) { image.width = width; image.height = height; }
          image.getContext('2d')!.drawImage(picture, 0, 0);
          image.dispatchEvent(new Event(PROJECTION_PAINTED, { bubbles: true }));
          displayFrame = new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
        if (!(picture instanceof HTMLImageElement)) picture.close();
      },
      painted,
      presentation: value => presentation?.update(value),
      ask: value => asks.show(value),
      state: changed,
      error: pause,
    });
  } catch (error) { lifetime.abort(); pictures.close(); presentation?.close(); surface.remove(); throw error; }
  const freeze = () => {
    if (freezing) return freezing;
    // The last picture stays, with the keyboard if it had it; nothing typed there goes anywhere from now on.
    frozen = true; ready = false;
    lifetime.abort();
    pictures.close();
    // Closing the watch releases held input. Keep its last decoded picture until the presentation is closed.
    freezing = Promise.resolve(client.close());
    return freezing;
  };
  return Object.freeze({
    pendingText: () => [...pendingText.values()].map(entry => ({ ...entry })),
    discardPendingText: (id: number) => pendingText.delete(id),
    setInteractive(value: boolean) {
      if (interactive === value) return;
      interactive = value; input.disabled = !value; surface.style.pointerEvents = value ? 'auto' : 'none';
      if (!value) { input.blur(); letGo(); }
    },
    freeze,
    close: async () => {
      try { await freeze(); }
      finally { clearTimeout(noticeTimer); presentation?.close(); surface.remove(); }
    },
  });
}
