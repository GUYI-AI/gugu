import { useLayoutEffect } from 'react';

/**
 * @@@fit-in-scroller — a column beside a list that stays where it starts while the page scrolls (`position: sticky` with
 * `top: var(--fit-top)`) and is exactly as tall as the part of the page's scroller below that point
 * (`var(--fit-height)`): the Marketplace's rail beside its lists, the App list beside an App's page, an expert's page
 * beside the experts. Measured, not guessed from the window: the page sits in a modal whose height is not the
 * viewport's, so `100vh` arithmetic overshoots it on a tall window and its bottom (the expert's「Use this expert」)
 * falls outside.
 *
 * Its start is read off its parent, since it may already be stuck. It is refit when the window resizes (the scroller is
 * as tall as the modal, and the modal is sized from the viewport) and when the page scrolls: what stands above the
 * column can still change height after the first fit (the Marketplace's tabs row settled 2px taller), and a stale start
 * moves the column when it sticks.
 */
export function useFitInScroller(target: () => HTMLElement | null, scroller: () => HTMLElement | null, active: boolean) {
  useLayoutEffect(() => {
    const column = active ? target() : null;
    const page = column ? scroller() : null;
    if (!column || !page) return;
    const fit = () => {
      // Inside the parent's top border, where the column itself starts (the Marketplace's rail sits under a 1px line).
      const parent = column.parentElement!;
      const top = parent.getBoundingClientRect().top + parent.clientTop - page.getBoundingClientRect().top + page.scrollTop;
      column.style.setProperty('--fit-top', `${top}px`);
      column.style.setProperty('--fit-height', `${page.clientHeight - top}px`);
    };
    fit();
    const view = column.ownerDocument.defaultView;
    view?.addEventListener('resize', fit);
    page.addEventListener('scroll', fit, { passive: true });
    return () => {
      view?.removeEventListener('resize', fit);
      page.removeEventListener('scroll', fit);
    };
  }, [active]);
}

/**
 * The nearest ancestor that scrolls vertically: the page a column is fitted into, and where a list's place is kept.
 * Read with the element's own window, which is not the main one when the page is popped out.
 */
export function scrollingAncestor(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node && !/(auto|scroll)/.test(node.ownerDocument.defaultView?.getComputedStyle(node).overflowY ?? '')) node = node.parentElement;
  return node;
}
