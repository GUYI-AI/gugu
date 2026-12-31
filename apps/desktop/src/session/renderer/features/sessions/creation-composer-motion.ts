import { CONVERSATION_CAPSULE_CLASS } from '../tabs/tab-bar/conversation-capsule';

export const dockEasing = 'cubic-bezier(0.32, 0.06, 0.2, 1)';
const defaultMotion = { duration: 900, easing: dockEasing };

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
let pending: { name: NameOrigin; title?: TitleTarget; sessionId: string; rect: DOMRect; radius: string; time: number; motion?: typeof defaultMotion } | undefined;

// The title may mount a frame before the composer portal. Avoid flashing it at the
// destination, with a bounded fallback if the composer never mounts.
export function bindCreationTitle(sessionId: string, node: HTMLElement) {
  const entry = pending;
  if (!entry?.name || entry.sessionId !== sessionId || !node.animate) return;
  const remaining = 900 - (performance.now() - entry.time);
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
    const motion = import.meta.env.DEV && style.getPropertyValue('--t-duration')
      ? { duration: Number(style.getPropertyValue('--t-duration')), easing: style.getPropertyValue('--t-curve') }
      : undefined;
    pending = { name: readName(bar), sessionId, rect, radius: style.borderRadius, time: performance.now(), motion };
  }
}

export function dockCreatedComposer(sessionId: string, slot: HTMLElement) {
  if (!pending || pending.sessionId !== sessionId) return;
  const bar = slot.querySelector<HTMLElement>('[data-slot="composer-bar"]');
  if (!bar?.animate) return;
  const end = bar.getBoundingClientRect();
  if (!end.width || !end.height) return;
  const { rect, radius, time, motion, name, title } = pending;
  title?.hold.cancel();
  pending = undefined;
  // Don't replay the entrance after a slow mount or a later visit to this tab.
  if (performance.now() - time > 900 || end.bottom <= rect.bottom + 4) return;
  return animateDock(bar, rect, end, radius, getComputedStyle(bar).borderRadius, motion ?? defaultMotion, false, name, title?.node);
}

// Transform the card on the compositor. Changing margins per frame would resize
// the editor and retrigger toolbar disclosure while the new chat is mounting.
function animateDock(bar: HTMLElement, from: DOMRect, to: DOMRect, startRadius: string, endRadius: string,
  timing: typeof defaultMotion, preview: boolean, name: NameOrigin, title?: HTMLElement) {
  if (timing.duration <= 0) return;
  const base = preview ? from : to;
  const frame = (rect: DOMRect, radius: string) => {
    const dx = rect.left - base.left + (rect.width - base.width) / 2;
    const dy = rect.top - base.top + (rect.height - base.height) / 2;
    const scale = rect.width / base.width;
    const vertical = rect.height / base.height;
    return { transform: `translate3d(${dx}px,${dy}px,0) scale(${scale},${vertical})`, borderRadius: `${parseFloat(radius) / scale}px / ${parseFloat(radius) / vertical}px` };
  };
  const options = { ...timing, id: 'creation-dock', fill: 'both' as const, endDelay: preview ? 250 : 0 };
  const card = bar.animate([frame(from, startRadius), frame(to, endRadius)], options);
  // Sample the reciprocal scale so labels and icons keep their natural width.
  // Anchoring each group at its own edge keeps the controls aligned.
  const inverse = Array.from({ length: 25 }, (_, i) => {
    const width = from.width + (to.width - from.width) * i / 24;
    const height = from.height + (to.height - from.height) * i / 24;
    return { x: base.width / width, y: base.height / height };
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
  const sample = preview && name ? previewTitle(bar, name.text) : undefined;
  const target = title ?? sample;
  const moving = name && target ? animateName(name, target, options, children) : undefined;
  if (preview) {
    const identity = bar.closest('section')?.querySelector('[data-testid="creation-identity"]');
    if (identity && sample) children.push(identity.animate([{ opacity: 0 }, { opacity: 0 }], options));
    const grid = bar.closest('section')?.querySelector('.agent-creation-settings');
    if (grid) children.push(grid.animate([{ opacity: 1 }, { opacity: 0, offset: 0.18 }, { opacity: 0 }], options));
  }
  const clear = () => {
    moving?.remove();
    sample?.remove();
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

// Only the design preview has no mounted conversation header.
function previewTitle(bar: HTMLElement, text: string) {
  const page = bar.closest('section');
  if (!page) return;
  const bounds = page.getBoundingClientRect();
  const title = bar.ownerDocument.createElement('div');
  title.className = CONVERSATION_CAPSULE_CLASS;
  title.setAttribute('aria-hidden', 'true');
  const label = bar.ownerDocument.createElement('span');
  label.className = 'truncate';
  label.textContent = text;
  title.append(label);
  Object.assign(title.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: 'var(--z-overlay-local)', top: bounds.top + 11 + 'px',
    left: bounds.left + bounds.width / 2 + 'px', translate: '-50% 0',
    maxWidth: bounds.width * 0.8 + 'px', backgroundColor: 'var(--capsule-bg)', boxShadow: 'var(--capsule-shadow)',
  });
  page.append(title);
  return title;
}

export function previewDock(bar: HTMLElement, page: HTMLElement, timing: typeof defaultMotion) {
  for (const animation of page.getAnimations({ subtree: true })) {
    if (animation.id === 'creation-dock') animation.cancel();
  }
  const rect = bar.getBoundingClientRect();
  const bounds = page.getBoundingClientRect();
  const width = Math.min(window.matchMedia('(min-width: 80rem)').matches ? 896 : 768,
    2 * (rect.left - bounds.left - 16) + rect.width);
  if (width <= 0 || !rect.width) return;
  const target = new DOMRect(rect.left + (rect.width - width) / 2, bounds.bottom - 56, width, 48);
  animateDock(bar, rect, target, getComputedStyle(bar).borderRadius, '24px', timing, true, readName(bar));
}
