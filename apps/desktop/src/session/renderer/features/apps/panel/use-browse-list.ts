import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useFitInScroller } from './use-fit-in-scroller';

/**
 * The market list beside an App's page (app-store.css `.mk-browse[data-browsing]`) is its own scroller: it stays where it
 * starts while the page scrolls, and is exactly as tall as the part of the page's scroller below that point
 * (@@@fit-in-scroller), so its last card can be reached and scrolling either side never moves the other. The open
 * App's card is brought to the middle of the list whenever another App is opened, from the list, a link or "Similar
 * apps".
 */
export function useBrowseList(root: RefObject<HTMLElement | null>, scroller: () => HTMLElement | null, selectedId: string | undefined, listed: number) {
  const centered = useRef<string | undefined>(undefined);
  const browsing = !!selectedId;
  useFitInScroller(() => root.current?.querySelector<HTMLElement>('.mk-browse[data-browsing] > .mk-browse-list') ?? null, scroller, browsing);
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>('.mk-browse[data-browsing] > .mk-browse-list');
    const card = list?.querySelector<HTMLElement>('[aria-current]');
    if (!selectedId) centered.current = undefined;
    // Its card may only arrive with the list (an App opened from a link before the market was read).
    if (!list || !card || centered.current === selectedId) return;
    const entering = centered.current === undefined;
    centered.current = selectedId;
    // Only the list moves: scrollIntoView would also scroll the page beside it.
    const offset = card.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTo({ top: offset - (list.clientHeight - card.offsetHeight) / 2, behavior: entering ? 'instant' : 'smooth' });
  }, [selectedId, listed]);
}
