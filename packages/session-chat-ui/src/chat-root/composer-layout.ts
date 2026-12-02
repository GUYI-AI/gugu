import { createEffect, createSignal, untrack } from 'solid-js';
import type { ChatRootProps, ComposerPlacement, ComposerPlacementOptions } from '../ChatRoot';
import { CHAT_COMPOSER_EDGE_FADE_PX } from '../layout-geometry';

// Vertical breathing room added above the first row and below the last row.
const TRANSCRIPT_VERTICAL_PADDING = 32;

type ComposerLayoutProps = Pick<ChatRootProps, 'composer' | 'composerPlacement' | 'embedded' | 'padTop' | 'padBottom'>;
type ComposerElements = {
  scroller: () => HTMLElement | undefined;
  slot: () => HTMLElement | undefined;
  layer: () => HTMLElement | undefined;
};

function resolveComposerPlacement(value: ComposerLayoutProps['composerPlacement']): ComposerPlacement {
  return value === undefined ? 'bottom' : typeof value === 'function' ? value() : value;
}

function readPadding(value: ComposerLayoutProps['padTop']): number {
  return value === undefined ? 0 : typeof value === 'function' ? value() : value;
}

function createComposerPadding(
  props: ComposerLayoutProps,
  elements: ComposerElements,
  effectiveComposerPlacement: () => ComposerPlacement,
) {
  const pagePadding = () => props.embedded ? 0 : TRANSCRIPT_VERTICAL_PADDING;
  const padTop = () => readPadding(props.padTop) + pagePadding();

  // The slot's observer drives its reserve. External hosts supply their own padding.
  // Bottom placement also reserves the painted edge fade so the last line remains readable.
  const [slotPadBottom, setSlotPadBottom] = createSignal(0);
  const padBottom = () => {
    if (props.composer === 'slot') return slotPadBottom() + pagePadding()
      + (effectiveComposerPlacement() === 'bottom' ? CHAT_COMPOSER_EDGE_FADE_PX : 0);
    return readPadding(props.padBottom) + pagePadding();
  };
  const updateSlotPadBottom = (boxHeight?: number) => {
    const height = props.composer !== 'slot' || effectiveComposerPlacement() === 'center'
      ? 0 : boxHeight ?? elements.slot()?.getBoundingClientRect().height ?? 0;
    setSlotPadBottom(height);
    // Write the non-inherited mask height on the scroller to avoid restyling every transcript row.
    elements.scroller()?.style.setProperty('--chat-composer-slot-h', `${height}px`);
  };
  return { padTop, padBottom, updateSlotPadBottom, setSlotPadBottom };
}

function animatePlacement(
  elements: ComposerElements,
  first: DOMRect | undefined,
  setComposerAnimating: (value: boolean) => void,
): void {
  const layer = elements.layer();
  const slot = elements.slot();
  if (!layer || !slot || !first) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const last = slot.getBoundingClientRect();
  const dx = first.left - last.left;
  const dy = first.top - last.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

  setComposerAnimating(false);
  layer.style.transition = 'none';
  layer.style.transform = `translate(${dx}px, ${dy}px)`;
  // Force layout so the inverted transform is committed before animating home.
  void layer.offsetHeight;
  layer.style.transition = '';
  setComposerAnimating(true);

  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    layer.removeEventListener('transitionend', cleanup);
    layer.style.transform = '';
    setComposerAnimating(false);
  };
  layer.addEventListener('transitionend', cleanup);
  window.setTimeout(cleanup, 560);
  requestAnimationFrame(() => {
    layer.style.transform = '';
  });
}

export function createComposerLayout(props: ComposerLayoutProps, elements: ComposerElements) {
  const [composerPlacement, setComposerPlacementSignal] = createSignal<ComposerPlacement>(
    resolveComposerPlacement(props.composerPlacement)
  );
  const [composerAnimating, setComposerAnimating] = createSignal(false);
  const effectiveComposerPlacement = () => props.composer === 'slot' ? composerPlacement() : 'bottom';
  const { padTop, padBottom, updateSlotPadBottom, setSlotPadBottom } = createComposerPadding(props, elements, effectiveComposerPlacement);

  const setComposerPlacement = (placement: ComposerPlacement, opts: ComposerPlacementOptions = {}) => {
    if (props.composer !== 'slot') {
      setComposerPlacementSignal(placement);
      setSlotPadBottom(0);
      return;
    }
    const current = untrack(composerPlacement);
    if (current === placement) {
      updateSlotPadBottom();
      return;
    }
    const first = elements.slot()?.getBoundingClientRect();
    setComposerPlacementSignal(placement);
    updateSlotPadBottom();
    if (opts.animate) animatePlacement(elements, first, setComposerAnimating);
  };

  const watchComposerPlacement = () => {
    createEffect(() => {
      if (typeof props.composerPlacement !== 'function') return;
      const next = props.composerPlacement();
      if (next !== composerPlacement()) setComposerPlacement(next, { animate: false });
    });
    createEffect(() => {
      effectiveComposerPlacement();
      updateSlotPadBottom();
    });
  };

  return { composerAnimating, effectiveComposerPlacement, padTop, padBottom, setComposerPlacement, updateSlotPadBottom, watchComposerPlacement };
}
