import { useLayoutEffect, type RefObject } from 'react';

/**
 * The signed card grows and shrinks over 180 ms when its draft gains or loses a line or its photos. Its content stays on
 * the bottom edge, so the keys never move. The parts are watched rather than the card: they keep their natural size while
 * the card is on its way. The full-screen editor has its own motion and is left alone.
 */
export function usePhoneCardMotion(active: boolean, root: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const node = root.current, card = active ? node?.querySelector<HTMLElement>('[data-slot="composer-bar"]') : null;
    if (!node || !card) return;
    let at: { height: string; borderRadius: string } | null = null;
    let motion: Animation | null = null;
    const shape = () => { const { height, borderRadius } = getComputedStyle(card); return { height, borderRadius }; };
    const parts = new ResizeObserver(() => {
      const from = motion?.playState === 'running' ? shape() : at;
      motion?.cancel();
      motion = null;
      if (node.hasAttribute('data-phone-expanded')) { at = null; return; }
      at = shape();
      if (from && from.height !== at.height) motion = card.animate([from, at], { duration: 180, easing: 'cubic-bezier(.2, 0, 0, 1)' });
    });
    const watch = () => { for (const part of card.children) parts.observe(part); };
    const children = new MutationObserver(watch);
    children.observe(card, { childList: true });
    watch();
    return () => { children.disconnect(); parts.disconnect(); motion?.cancel(); };
  }, [active, root]);
}
