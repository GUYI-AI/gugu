import { useLayoutEffect } from 'react';

/**
 * @@@fit-in-scroller — measure the space left in the page's scroller below a section. The Marketplace rail and
 * App list use --fit-top to stay in place. The expert builder uses --fit-height for the entire two-column grid
 * so each side scrolls within the modal and the copy action stays visible.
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
