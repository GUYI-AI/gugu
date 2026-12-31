/** Release viewport containers and WebKit ancestor clipping without moving the editor node. */
export function releasePhoneEditorContainingBlocks(root: HTMLElement): () => void {
  const restored: Array<() => void> = [];
  const expandedValues: Record<string, string> = {
    'container-type': 'normal', contain: 'none', transform: 'none',
    translate: 'none', rotate: 'none', scale: 'none', perspective: 'none',
    filter: 'none', 'backdrop-filter': 'none', '-webkit-backdrop-filter': 'none',
    'content-visibility': 'visible', 'will-change': 'auto',
    isolation: 'auto', 'z-index': 'auto', 'overflow-x': 'visible', 'overflow-y': 'visible',
  };
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    const element = node;
    const computed = getComputedStyle(element);
    for (const [name, value] of Object.entries(expandedValues)) {
      const current = computed.getPropertyValue(name);
      if (!current || current === value) continue;
      const previous = element.style.getPropertyValue(name);
      const priority = element.style.getPropertyPriority(name);
      element.style.setProperty(name, value, 'important');
      restored.push(() => {
        if (previous) element.style.setProperty(name, previous, priority);
        else element.style.removeProperty(name);
      });
    }
  }
  return () => { for (const restore of restored.reverse()) restore(); };
}

/** Where the compact card would sit now: the draft may have changed height while it was expanded. */
export function compactPhoneEditor(root: HTMLElement): DOMRect {
  root.removeAttribute('data-phone-expanded');
  root.style.removeProperty('min-height');
  const card = root.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect();
  root.style.minHeight = `${root.getBoundingClientRect().height}px`;
  root.setAttribute('data-phone-expanded', 'true');
  return card;
}

/** Every edge runs on one curve between the compact card and the full editor, keeping the keys aligned even when the compact form is centered. */
export function growPhoneEditor(root: HTMLElement, compact: DOMRect, direction: 'normal' | 'reverse'): Animation[] {
  const timing: KeyframeAnimationOptions = { duration: 250, easing: direction === 'normal' ? 'cubic-bezier(.4, 0, .2, 1)' : 'cubic-bezier(.8, 0, .6, 1)', direction, fill: direction === 'normal' ? 'backwards' : 'both' };
  const bar = root.querySelector<HTMLElement>('[data-slot="composer-bar"]')!;
  const tools = root.querySelector<HTMLElement>('[data-slot="composer-phone-chat-tools"]');
  const line = root.querySelector<HTMLElement>('[data-slot="composer-notification"]');
  const full = getComputedStyle(bar);
  const row = tools && getComputedStyle(tools);
  // The messages fade into the page on the same curve, above the dock that the card covers as it grows.
  const messages = root.closest('[data-phone-chat-surface]')?.querySelector('[data-phone-chat-list]');
  const fade = messages ? [messages.animate([{ opacity: 1 }, { opacity: 0 }], timing)] : [];
  // From where the multiline card holds its keys (phone-chat-draft.css: right 4px, bottom 4px), so they start in place.
  const keys = row ? [tools.animate([{ right: '4px', bottom: '4px' }, { right: row.right, bottom: row.bottom }], timing)] : [];
  if (root.hasAttribute('data-phone-inline-tools')) {
    for (const key of bar.querySelectorAll<HTMLElement>(':scope > :is([data-phone-attachment], [data-phone-expressions])')) {
      const end = getComputedStyle(key);
      const side = key.hasAttribute('data-phone-attachment') ? 'left' : 'right';
      keys.push(key.animate([{ [side]: side === 'left' ? '4px' : '76px', bottom: '4px' }, { [side]: end[side], bottom: end.bottom }], timing));
    }
  }
  // The line that says who is notified keeps its place in that row, beside the editor key (composer-notification.css: left 44px, bottom 6px; where
  // the attach key is in the card, left 84px and held by its middle one caption line up).
  const place = line && getComputedStyle(line);
  const inline = root.hasAttribute('data-phone-inline-tools');
  const held = inline ? { left: '84px', bottom: 'var(--lh-caption)', maxWidth: 'calc(100% - 92px - var(--gg-phone-draft-inline-end, 44px))' } : { left: '44px', bottom: '6px' };
  const notice = place ? [line.animate([held, { left: place.left, bottom: place.bottom, ...(inline && { maxWidth: place.maxWidth }) }], timing)] : [];
  return [bar.animate([
    { left: `${compact.left}px`, top: `${compact.top}px`, width: `${compact.width}px`, height: `${compact.height}px`, padding: '0px', borderRadius: '20px' },
    { left: full.left, top: full.top, width: full.width, height: full.height, padding: full.padding, borderRadius: full.borderRadius },
  ], timing), ...keys, ...notice, ...fade];
}
