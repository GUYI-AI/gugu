const dockMotion = { duration: 900, easing: 'cubic-bezier(0.32, 0.06, 0.2, 1)' };

function readName(bar: HTMLElement) {
  const input = bar.closest('section')?.querySelector<HTMLInputElement>('.agent-creation-name input');
  if (!input) return;
  const rect = input.getBoundingClientRect();
  const text = input.value.trim() || input.placeholder;
  if (!rect.width || !text) return;
  return { rect, text, size: parseFloat(getComputedStyle(input).fontSize) };
}

type NameOrigin = ReturnType<typeof readName>;
type TitleTarget = { node: HTMLElement; hold: Animation };
let pending: { name: NameOrigin; title?: TitleTarget; sessionId: string; rect: DOMRect; radius: string; time: number } | undefined;

// The title may mount a frame before the composer portal. Avoid flashing it at the
// destination, with a bounded fallback if the composer never mounts.
export function bindCreationTitle(sessionId: string, node: HTMLElement) {
  const entry = pending;
  if (!entry?.name || entry.sessionId !== sessionId || !node.animate) return;
  const remaining = dockMotion.duration - (performance.now() - entry.time);
  if (remaining <= 0) return;
  const hold = node.animate([{ opacity: 0 }, { opacity: 0 }], remaining);
  entry.title = { node, hold };
  return () => {
    hold.cancel();
    if (entry.title?.node === node) entry.title = undefined;
  };
}

export function rememberCreationComposer(sessionId: string, host: HTMLElement | null) {
  pending?.title?.hold.cancel();
  pending = undefined;
  const bar = host?.querySelector<HTMLElement>('[data-slot="composer-bar"]');
  if (!bar || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const rect = bar.getBoundingClientRect();
  if (rect.width && rect.height) {
    const style = getComputedStyle(bar);
    pending = { name: readName(bar), sessionId, rect, radius: style.borderRadius, time: performance.now() };
  }
}

export function dockCreatedComposer(sessionId: string, slot: HTMLElement) {
  if (!pending || pending.sessionId !== sessionId) return;
  const bar = slot.querySelector<HTMLElement>('[data-slot="composer-bar"]');
  if (!bar?.animate) return;
  const end = bar.getBoundingClientRect();
  if (!end.width || !end.height) return;
  const { rect, radius, time, name, title } = pending;
  title?.hold.cancel();
  pending = undefined;
  // Don't replay the entrance after a slow mount or a later visit to this tab.
  if (performance.now() - time > dockMotion.duration || end.bottom <= rect.bottom + 4) return;
  return animateDock(bar, rect, end, radius, getComputedStyle(bar).borderRadius, name, title?.node);
}

// Transform the card on the compositor. Changing margins per frame would resize
// the editor and retrigger toolbar disclosure while the new chat is mounting.
function animateDock(bar: HTMLElement, from: DOMRect, to: DOMRect, startRadius: string, endRadius: string,
  name: NameOrigin, title?: HTMLElement) {
  const frame = (rect: DOMRect, radius: string) => {
    const dx = rect.left - to.left + (rect.width - to.width) / 2;
    const dy = rect.top - to.top + (rect.height - to.height) / 2;
    const scale = rect.width / to.width;
    const vertical = rect.height / to.height;
    return { transform: `translate3d(${dx}px,${dy}px,0) scale(${scale},${vertical})`, borderRadius: `${parseFloat(radius) / scale}px / ${parseFloat(radius) / vertical}px` };
  };
  const options = { ...dockMotion, id: 'creation-dock', fill: 'both' as const };
  const card = bar.animate([frame(from, startRadius), frame(to, endRadius)], options);
  // Sample the reciprocal scale so labels and icons keep their natural width.
  // Anchoring each group at its own edge keeps the controls aligned.
  const inverse = Array.from({ length: 25 }, (_, i) => {
    const width = from.width + (to.width - from.width) * i / 24;
    const height = from.height + (to.height - from.height) * i / 24;
    return { x: to.width / width, y: to.height / height };
  });
  const children = Array.from(bar.querySelectorAll<HTMLElement>(
    '[data-slot="composer-input"],[data-slot="composer-actions-start"],[data-slot="composer-actions-end"]'
  ), node => {
    const origin = node.dataset.slot === 'composer-actions-end' ? 'right center' : 'left center';
    return node.animate(inverse.map(({ x, y }) => ({
      transformOrigin: origin,
      transform: `scale(${x},${y})`,
    })), options);
  });
  const moving = name && title ? animateName(name, title, options, children) : undefined;
  const clear = () => {
    moving?.remove();
    card.onfinish = card.oncancel = null;
    card.cancel();
    children.forEach(child => child.cancel());
  };
  card.onfinish = clear;
  card.oncancel = clear;
  return clear;
}

// The tab strip clips anything below its 56px header. Draw the title outside it
// until the last frame, using the final text box and typography at scale 1.
function animateName(name: NonNullable<NameOrigin>, title: HTMLElement,
  options: KeyframeAnimationOptions, animations: Animation[]) {
  const text = title.querySelector<HTMLElement>(':scope > .truncate') ?? title;
  const end = text.getBoundingClientRect();
  if (!end.width || !end.height) return;
  const dx = name.rect.left + name.rect.width / 2 - end.left - end.width / 2;
  const dy = name.rect.top + name.rect.height / 2 - end.top - end.height / 2;
  if (dy <= 0) return;
  const style = getComputedStyle(text);
  const scale = name.size / parseFloat(style.fontSize);
  const moving = title.ownerDocument.createElement('span');
  moving.dataset.creationTitle = '';
  moving.setAttribute('aria-hidden', 'true');
  moving.textContent = name.text;
  Object.assign(moving.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: 'var(--z-overlay-local)', whiteSpace: 'nowrap',
    overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'center',
    font: style.font, letterSpacing: style.letterSpacing, color: style.color,
    lineHeight: end.height + 'px', width: end.width + 'px', height: end.height + 'px',
    left: end.left + 'px', top: end.top + 'px',
  });
  title.ownerDocument.body.append(moving);
  animations.push(moving.animate([
    { transform: `translate3d(${dx}px,${dy}px,0) scale(${scale})` },
    { transform: 'none' },
  ], options));
  animations.push(text.animate([{ opacity: 0 }, { opacity: 0 }], options));
  // The capsule appears behind the arriving text. Reveal its own text only
  // when the moving layer is removed, in the same frame.
  if (text !== title) animations.push(title.animate([
    { opacity: 0 }, { opacity: 0, offset: 0.92 }, { opacity: 1 },
  ], options));
  return moving;
}
